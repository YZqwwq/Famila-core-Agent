"""Offline supervisor checks using a real sleeping child and isolated receipt files."""
import asyncio
import importlib.util
import json
import os
from pathlib import Path
import signal
import sys
import tempfile
import unittest
from unittest.mock import patch

spec = importlib.util.spec_from_file_location("supervisor", Path(__file__).resolve().parents[1] / "ops/codex-test/supervisor.py")
broker = importlib.util.module_from_spec(spec)
spec.loader.exec_module(broker)


class Checks(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.enterContext(patch.object(broker, "STATE", self.root))
        self.s = broker.Supervisor()
        self.addCleanup(self.s.db.close)
        self.job = "codex-" + "1"*64
        self.req = dict(id=self.job, instruction="fixture", after=0, stop=False)

    async def test_concurrency_and_restart(self):
        gate = asyncio.Event()
        async def hold(*_):
            await gate.wait()
        with patch.object(self.s, "run", hold):
            self.s.sync(self.req)
            other = dict(self.req, id="codex-"+"2"*64)
            self.assertEqual(self.s.sync(other)["events"], [])
            self.assertEqual(len(self.s.active), 1)
            gate.set()
            await asyncio.sleep(0)
        recovered = broker.Supervisor()
        self.addCleanup(recovered.db.close)
        async def stop(*_): return 0
        with patch.object(broker, "control", stop):
            await recovered.recover()
        events = recovered.sync(self.req)["events"]
        self.assertEqual([e["status"] for e in events], ["running","failed"])
        self.assertEqual(recovered.sync(dict(self.req,after=1))["events"], events[1:])

    async def monitor_child(self, cancel_after, hard_after, close_stdout=False):
        p = await asyncio.create_subprocess_exec(sys.executable,"-c",
            "import os,time;" + ("os.close(1);" if close_stdout else "") + "time.sleep(45)",start_new_session=True,stdout=asyncio.subprocess.PIPE)
        async def kill(*_):
            if p.returncode is None:
                os.killpg(p.pid, signal.SIGKILL)
                await p.wait()
        stop = asyncio.Event()
        timer = None
        if cancel_after:
            timer = asyncio.get_running_loop().call_later(cancel_after,stop.set)
        try:
            with patch.object(broker,"control",kill):
                return await self.s.monitor(self.job,p,stop,broker.time.monotonic()+hard_after)
        finally:
            if timer: timer.cancel()
            await kill()

    async def test_timeout(self):
        state, reason = await self.monitor_child(None,0.2)
        self.assertEqual(state,"failed")
        self.assertIn("期限",reason)

    async def test_cancel(self):
        state,_ = await self.monitor_child(.1,20)
        self.assertEqual(state,"cancelled")

    async def test_cancel_after_output_closed(self):
        state,_ = await asyncio.wait_for(self.monitor_child(.15,20,True),3)
        self.assertEqual(state,"cancelled")

    async def command_observations(self, *, command, moving):
        jobspace = self.root/self.job
        jobspace.mkdir()
        (jobspace/"report.md").write_text("result")
        self.s.stall = .5
        self.s.heartbeat = .6
        outcome = json.dumps(dict(outcome="delivered",summary="ok",artifacts=["report.md"]))
        initial = {"type":"item.started","item":{"type":"command_execution","id":"fixture"}} if command else {"type":"turn.started"}
        events = [initial, {"type":"item.completed","item":{"type":"command_execution","id":"fixture"}},
            {"type":"item.completed","item":{"type":"agent_message","text":outcome}},{"type":"turn.completed"}]
        program = ("import time,sys,json; events=json.loads(sys.argv[1]); print(json.dumps(events[0]),flush=True);"
                   "time.sleep(3.4);[print(json.dumps(e),flush=True) for e in events[1:]]")
        proc=await asyncio.create_subprocess_exec(sys.executable,"-c",program,json.dumps(events),stdout=asyncio.subprocess.PIPE)
        with patch.object(broker,"WORK",self.root), patch.object(broker,"activity",
                side_effect=lambda _: broker.time.monotonic() if moving else 1):
            state,_=await self.s.monitor(self.job,proc,asyncio.Event(),broker.time.monotonic()+8)
        self.assertEqual(state,"completed")
        return [r[0] for r in self.s.db.execute("select summary from events order by revision")]

    async def test_quiet_model_is_not_a_stuck_command(self):
        rows=await self.command_observations(command=False,moving=False)
        self.assertFalse(any("原因未知" in r for r in rows))
        self.assertTrue(any("等待下一条" in r for r in rows))

    async def test_download_progress(self):
        rows=await self.command_observations(command=True,moving=True)
        self.assertFalse(any("原因未知" in r for r in rows))

    async def test_stall_and_recovery(self):
        rows=await self.command_observations(command=True,moving=False)
        self.assertEqual(sum("原因未知" in r for r in rows),1)
        self.assertTrue(any("重新观察" in r for r in rows))

    async def test_scoped_permission(self):
        permission=dict(action="publish",target="fixture",reason="needs consent")
        state,details=broker.finish(self.root,dict(outcome="needs_permission",summary="waiting",permission=permission))
        self.assertEqual(state,"waiting_confirmation")
        self.assertTrue(json.loads(details)["runEnded"])

    async def test_long_output(self):
        (self.root / "report.md").write_text("report")
        data=dict(summary="字"*10000, outcome="delivered",artifacts=["report.md"])
        state,text=broker.finish(self.root,data)
        self.assertEqual(state,"completed")
        self.assertEqual(len(json.loads(text)["summary"]),200)
        self.assertEqual(json.loads(text)["documents"][0]["markdown"], "report")
        with self.assertRaises(ValueError):
            broker.artifact(self.root,"../private")
        self.assertEqual(broker.clean("password=fixture",500),"内容含疑似凭据，已省略")


if __name__=="__main__":
    unittest.main(verbosity=2)

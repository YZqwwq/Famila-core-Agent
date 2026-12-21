package app.famila.chat;

import android.content.Context;
import android.util.Log;
import android.webkit.CookieManager;
import org.json.JSONArray;
import org.json.JSONObject;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.UUID;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

final class AttendanceClient {
    private static final ExecutorService WORKER = Executors.newSingleThreadExecutor();

    static JSONObject buildEvent(String kind, String source, long eventAt, long rawAt, long calibratedAt, String extraNote) {
        JSONObject obj = new JSONObject();
        try {
            obj.put("id", "att_" + UUID.randomUUID().toString().replace("-", ""));
            obj.put("kind", kind);
            obj.put("source", source);
            obj.put("eventAt", eventAt);
            obj.put("rawAt", rawAt);
            if (calibratedAt > 0L) obj.put("calibratedAt", calibratedAt);
            if (extraNote != null && !extraNote.isEmpty()) {
                JSONObject meta = new JSONObject();
                meta.put("detail", extraNote);
                obj.put("meta", meta);
            }
        } catch (Exception ignored) {}
        return obj;
    }

    static void enqueueAndFlush(Context context, JSONObject event, Runnable onDelivered) {
        AttendancePrefs prefs = new AttendancePrefs(context);
        prefs.enqueueEvent(event);
        flush(context, onDelivered);
    }

    static void flush(Context context, Runnable onDelivered) {
        final Context appCtx = context.getApplicationContext();
        WORKER.execute(() -> {
            AttendancePrefs prefs = new AttendancePrefs(appCtx);
            JSONArray queue = prefs.getQueue();
            if (queue.length() == 0) return;

            String origin = appCtx.getString(R.string.mobile_origin);
            String cookie;
            try {
                cookie = CookieManager.getInstance().getCookie(origin);
            } catch (Throwable t) {
                return;
            }
            if (cookie == null || !cookie.contains("famila_session=")) return;

            JSONArray remaining = new JSONArray();
            boolean deliveredAny = false;
            boolean stop = false;
            for (int i = 0; i < queue.length(); i++) {
                JSONObject item = queue.optJSONObject(i);
                if (item == null) continue;
                if (stop) {
                    remaining.put(item);
                    continue;
                }
                int code = postEvent(origin, cookie, item);
                if (code == 200 || code == 204 || code == 400) {
                    deliveredAny = true;
                } else if (code == 401 || code == 403) {
                    // Session expired or tester account; keep or drop cleanly without hammering server.
                    remaining.put(item);
                    stop = true;
                } else {
                    remaining.put(item);
                    stop = true;
                }
            }
            prefs.saveQueue(remaining);
            if (deliveredAny && onDelivered != null) {
                try { onDelivered.run(); } catch (Throwable ignored) {}
            }
        });
    }

    private static int postEvent(String origin, String cookie, JSONObject payload) {
        HttpURLConnection conn = null;
        try {
            URL url = new URL(new URL(origin), "/api/attendance/event");
            conn = (HttpURLConnection) url.openConnection();
            conn.setRequestMethod("POST");
            conn.setInstanceFollowRedirects(false);
            conn.setConnectTimeout(8000);
            conn.setReadTimeout(12000);
            conn.setDoOutput(true);
            conn.setRequestProperty("Content-Type", "application/json; charset=utf-8");
            conn.setRequestProperty("Origin", origin);
            conn.setRequestProperty("Cookie", cookie);
            byte[] bytes = payload.toString().getBytes(StandardCharsets.UTF_8);
            try (OutputStream out = conn.getOutputStream()) {
                out.write(bytes);
            }
            return conn.getResponseCode();
        } catch (Exception e) {
            Log.w("FamilaAttendance", "Sync deferred", e);
            return -1;
        } finally {
            if (conn != null) conn.disconnect();
        }
    }
}

package app.famila.chat;

import android.app.Activity;
import android.app.AlertDialog;
import android.content.Intent;
import android.content.pm.PackageInfo;
import android.net.Uri;
import android.os.Build;
import android.provider.Settings;
import android.util.Log;
import androidx.core.content.FileProvider;
import org.json.JSONObject;
import java.io.*;
import java.net.*;
import java.security.MessageDigest;
import java.util.Locale;
import java.util.concurrent.Executors;
import java.util.concurrent.ExecutorService;

final class AppUpdate {
    private static final ExecutorService worker = Executors.newSingleThreadExecutor();
    private final Activity activity;
    private final Uri origin;

    AppUpdate(Activity activity, Uri origin) { this.activity = activity; this.origin = origin; }
    private HttpURLConnection open(String path) throws IOException {
        HttpURLConnection c = (HttpURLConnection)new URL(new URL(origin.toString()),path).openConnection();
        c.setInstanceFollowRedirects(false);
        c.setConnectTimeout(8000);
        c.setReadTimeout(30000);
        return c;
    }
    private long version(PackageInfo info) {
        return Build.VERSION.SDK_INT >= 28 ? info.getLongVersionCode() : info.versionCode;
    }
    private boolean checking;
    private boolean notifyResult;
    private void toast(String message) {
        if (!activity.isFinishing() && !activity.isDestroyed())
            android.widget.Toast.makeText(activity, message, android.widget.Toast.LENGTH_SHORT).show();
    }
    void check(boolean manual) {
        if (manual) toast("正在检查服务器更新…");
        if (checking) {
            if (manual) notifyResult = true;
            return;
        }
        checking = true;
        notifyResult = manual;
        worker.execute(() -> {
            String message = "更新检查失败，请稍后重试";
            try {
                HttpURLConnection manifest = open("/updates/android");
                JSONObject data;
                try {
                    int status = manifest.getResponseCode();
                    if (status == 204) { message = "服务器暂无已发布版本"; return; }
                    if (status != 200) return;
                    ByteArrayOutputStream bytes = new ByteArrayOutputStream();
                    try (InputStream stream = manifest.getInputStream()) {
                        copy(stream, bytes, 8192, null);
                    }
                    data = new JSONObject(bytes.toString("UTF-8"));
                } finally { manifest.disconnect(); }
                long build = data.getLong("build");
                if (build <= version(activity.getPackageManager().getPackageInfo(activity.getPackageName(),0))) {
                    message = "当前已是最新版本";
                    return;
                }
                String hash = data.getString("sha256");
                long size = data.getLong("bytes");
                if (!hash.matches("[a-f0-9]{64}") || size <= 0 || size > 128L*1024*1024) return;
                File dir = new File(activity.getCacheDir(),"updates");
                if (!dir.isDirectory() && !dir.mkdir()) return;
                File apk = new File(dir, hash + ".apk");
                if (!apk.isFile()) {
                    File tmp = File.createTempFile("incoming-", ".tmp",dir);
                    try {
                        HttpURLConnection c = open("/updates/packages/" + hash + ".apk");
                        MessageDigest digest = MessageDigest.getInstance("SHA-256");
                        try {
                            if (c.getResponseCode() != 200) return;
                            try (InputStream in = c.getInputStream(); OutputStream out = new FileOutputStream(tmp)) {
                                if (copy(in,out,size,digest) != size) return;
                            }
                        } finally { c.disconnect(); }
                        StringBuilder actual = new StringBuilder();
                        for (byte b : digest.digest()) actual.append(String.format(Locale.ROOT,"%02x",b));
                        if (!hash.contentEquals(actual) || !tmp.renameTo(apk)) return;
                    } finally { tmp.delete(); }
                }
                PackageInfo info = activity.getPackageManager().getPackageArchiveInfo(apk.getPath(),0);
                if (info == null || !activity.getPackageName().equals(info.packageName) || version(info) != build) return;
                message = null;
                activity.runOnUiThread(() -> {
                    if (activity.isFinishing() || activity.isDestroyed()) return;
                    new AlertDialog.Builder(activity).setTitle("Famila 更新已下载").setMessage("安装版本 " + build + "？")
                        .setNegativeButton("稍后",null).setPositiveButton("继续", (dialog,which) -> install(apk)).show();
                });
            } catch (Exception e) { Log.w("Famila","Update check unavailable",e); }
            finally {
                final String result = message;
                activity.runOnUiThread(() -> {
                    checking = false;
                    if (notifyResult && result != null) toast(result);
                });
            }
        });
    }
    private static long copy(InputStream in, OutputStream out, long limit, MessageDigest digest) throws IOException {
        byte[] buf = new byte[16384];
        long total = 0;
        for (int n; (n=in.read(buf)) != -1;) {
            total += n;
            if (total > limit) throw new IOException("Update exceeds declared size");
            if (digest != null) digest.update(buf,0,n);
            out.write(buf,0,n);
        }
        return total;
    }
    void resumeInstallation() {
        String hash = activity.getPreferences(0).getString("requestedUpdate", "");
        activity.getPreferences(0).edit().remove("requestedUpdate").apply();
        if (hash.matches("[a-f0-9]{64}\\.apk") && activity.getPackageManager().canRequestPackageInstalls()) {
            File apk = new File(new File(activity.getCacheDir(),"updates"),hash);
            if (apk.isFile()) install(apk);
        }
    }
    private void install(File apk) {
        try {
            if (!activity.getPackageManager().canRequestPackageInstalls()) {
                activity.getPreferences(0).edit().putString("requestedUpdate",apk.getName()).apply();
                activity.startActivityForResult(new Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,Uri.parse("package:"+activity.getPackageName())), 701);
                return;
            }
            Uri uri = FileProvider.getUriForFile(activity,activity.getPackageName()+".updates",apk);
            activity.startActivity(new Intent(Intent.ACTION_VIEW).setDataAndType(uri,"application/vnd.android.package-archive")
                .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION));
        } catch (RuntimeException e) { Log.w("Famila","Installer unavailable",e); }
    }
}

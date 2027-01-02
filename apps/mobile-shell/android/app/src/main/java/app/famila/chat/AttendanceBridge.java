package app.famila.chat;

import android.Manifest;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.location.Location;
import android.net.Uri;
import android.nfc.NfcAdapter;
import android.os.Build;
import android.os.PowerManager;
import android.provider.Settings;
import android.webkit.JavascriptInterface;
import android.webkit.WebView;
import androidx.core.content.ContextCompat;
import org.json.JSONArray;
import org.json.JSONObject;
import java.util.List;

final class AttendanceBridge {
    private final ChatActivity activity;
    private final WebView web;
    private final Uri origin;
    private final AttendancePrefs prefs;

    AttendanceBridge(ChatActivity activity, WebView web, Uri origin) {
        this.activity = activity;
        this.web = web;
        this.origin = origin;
        this.prefs = new AttendancePrefs(activity);
    }

    private boolean isTrustedOrigin() {
        final boolean[] ok = new boolean[] { false };
        final Object lock = new Object();
        activity.runOnUiThread(() -> {
            try {
                String url = web.getUrl();
                if (url != null) {
                    Uri u = Uri.parse(url);
                    ok[0] = "https".equals(u.getScheme()) && origin.getAuthority() != null && origin.getAuthority().equalsIgnoreCase(u.getAuthority());
                }
            } catch (Throwable ignored) {}
            synchronized (lock) { lock.notifyAll(); }
        });
        synchronized (lock) {
            try { lock.wait(1500); } catch (InterruptedException ignored) {}
        }
        return ok[0];
    }

    @JavascriptInterface
    public String getStatusJson() {
        if (!isTrustedOrigin()) return "{}";
        JSONObject out = new JSONObject();
        try {
            JSONObject perms = new JSONObject();
            boolean fine = ContextCompat.checkSelfPermission(activity, Manifest.permission.ACCESS_FINE_LOCATION) == PackageManager.PERMISSION_GRANTED;
            boolean coarse = ContextCompat.checkSelfPermission(activity, Manifest.permission.ACCESS_COARSE_LOCATION) == PackageManager.PERMISSION_GRANTED;
            boolean bg = Build.VERSION.SDK_INT < Build.VERSION_CODES.Q
                || ContextCompat.checkSelfPermission(activity, Manifest.permission.ACCESS_BACKGROUND_LOCATION) == PackageManager.PERMISSION_GRANTED;
            PowerManager pm = (PowerManager) activity.getSystemService(Context.POWER_SERVICE);
            boolean batteryIgnored = pm != null && pm.isIgnoringBatteryOptimizations(activity.getPackageName());
            NfcAdapter nfc = NfcAdapter.getDefaultAdapter(activity);

            perms.put("location", fine || coarse);
            perms.put("backgroundLocation", bg);
            perms.put("usageStats", WalletUsageHelper.hasUsagePermission(activity));
            perms.put("batteryIgnored", batteryIgnored);
            perms.put("nfcAvailable", nfc != null);

            out.put("permissions", perms);
            out.put("monitoringRunning", AttendanceService.isRunning());
            out.put("currentWifi", AttendanceService.readCurrentWifiSsid(activity));
            out.put("pendingQueueCount", prefs.getQueueSize());

            List<String> wallets = WalletUsageHelper.listInstalledWallets(activity, prefs.getWalletPackages());
            JSONArray wa = new JSONArray();
            for (String w : wallets) wa.put(w);
            out.put("installedWallets", wa);
        } catch (Exception ignored) {}
        return out.toString();
    }

    @JavascriptInterface
    public String captureOfficeSnapshot() {
        if (!isTrustedOrigin()) return "{\"error\":\"未授权来源\"}";
        JSONObject out = new JSONObject();
        try {
            if (!AttendanceService.hasLocationPermission(activity)) {
                out.put("error", "请先点击“授权定位”后再登记公司位置与 Wi-Fi");
                return out.toString();
            }
            String ssid = AttendanceService.readCurrentWifiSsid(activity);
            if (!ssid.isEmpty()) out.put("wifiSsid", ssid);
            Location loc = AttendanceService.readBestLastLocation(activity);
            if (loc != null) {
                out.put("lat", loc.getLatitude());
                out.put("lng", loc.getLongitude());
                out.put("accuracy", loc.getAccuracy());
            }
            if (ssid.isEmpty() && loc == null) {
                out.put("error", "暂未获取到当前 Wi-Fi 或定位，请确认已开启手机定位开关后重试");
            }
        } catch (Exception e) {
            try { out.put("error", "读取公司位置失败"); } catch (Exception ignored) {}
        }
        return out.toString();
    }

    @JavascriptInterface
    public void syncConfig(String json) {
        if (!isTrustedOrigin()) return;
        prefs.saveConfigJson(json);
        AttendanceService.syncServiceState(activity);
    }

    @JavascriptInterface
    public void requestLocationPermission() {
        if (!isTrustedOrigin()) return;
        activity.runOnUiThread(activity::requestAttendanceLocationPermissions);
    }

    @JavascriptInterface
    public boolean hasMicrophonePermission() {
        if (!isTrustedOrigin()) return false;
        return ContextCompat.checkSelfPermission(activity, Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED;
    }

    @JavascriptInterface
    public void requestMicrophonePermission() {
        if (!isTrustedOrigin()) return;
        activity.runOnUiThread(activity::requestMicrophonePermissionDirect);
    }

    @JavascriptInterface
    public void openAppSettings() {
        if (!isTrustedOrigin()) return;
        activity.runOnUiThread(activity::openAppDetailsSettings);
    }

    @JavascriptInterface
    public void openUsageAccessSettings() {
        if (!isTrustedOrigin()) return;
        activity.runOnUiThread(() -> {
            try {
                activity.startActivity(new Intent(Settings.ACTION_USAGE_ACCESS_SETTINGS));
            } catch (Throwable ignored) {}
        });
    }

    @JavascriptInterface
    public void requestIgnoreBatteryOptimization() {
        if (!isTrustedOrigin()) return;
        activity.runOnUiThread(() -> {
            try {
                Intent i = new Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS);
                i.setData(Uri.parse("package:" + activity.getPackageName()));
                activity.startActivity(i);
            } catch (Throwable t) {
                try {
                    activity.startActivity(new Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS));
                } catch (Throwable ignored) {}
            }
        });
    }

    @JavascriptInterface
    public void startNfcBindMode() {
        if (!isTrustedOrigin()) return;
        activity.runOnUiThread(activity::enableNfcBindMode);
    }
}

package app.famila.chat;

import android.Manifest;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.content.pm.ServiceInfo;
import android.location.Location;
import android.location.LocationListener;
import android.location.LocationManager;
import android.net.ConnectivityManager;
import android.net.Network;
import android.net.NetworkCapabilities;
import android.net.NetworkRequest;
import android.net.wifi.WifiInfo;
import android.net.wifi.WifiManager;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import android.util.Log;
import androidx.core.content.ContextCompat;
import org.json.JSONObject;
import java.util.List;

/**
 * Low-power native office presence monitor (no Google Play Services required).
 * Combines Wi-Fi SSID + native LocationManager geofence with on-demand wallet launch timestamp calibration.
 */
public final class AttendanceService extends Service {
    private static final String CHANNEL_ID = "famila_attendance_quiet";
    private static final int NOTIF_ID = 4102;
    private static final long TICK_MS = 120_000L; // 2-minute debounce & queue flush check
    private static volatile boolean running = false;

    private AttendancePrefs prefs;
    private Handler handler;
    private ConnectivityManager connectivityManager;
    private ConnectivityManager.NetworkCallback wifiCallback;
    private LocationManager locationManager;
    private LocationListener locationListener;

    private final Runnable periodicCheck = new Runnable() {
        @Override public void run() {
            try {
                checkCurrentState("periodic");
                settlePendingLeaveIfDue();
                AttendanceClient.flush(AttendanceService.this, null);
            } catch (Throwable t) {
                Log.w("FamilaAttendance", "Periodic check error", t);
            }
            if (handler != null) handler.postDelayed(this, TICK_MS);
        }
    };

    static boolean isRunning() {
        return running;
    }

    static void syncServiceState(Context context) {
        Context app = context.getApplicationContext();
        AttendancePrefs p = new AttendancePrefs(app);
        boolean hasLoc = hasLocationPermission(app);
        boolean configured = !p.getOfficeWifiSsids().isEmpty() || p.hasOfficeLocation();
        if (p.isEnabled() && hasLoc && configured) {
            Intent intent = new Intent(app, AttendanceService.class);
            try {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                    app.startForegroundService(intent);
                } else {
                    app.startService(intent);
                }
            } catch (Throwable t) {
                Log.w("FamilaAttendance", "Cannot start service right now", t);
            }
        } else {
            try {
                app.stopService(new Intent(app, AttendanceService.class));
            } catch (Throwable ignored) {}
        }
    }

    static boolean hasLocationPermission(Context context) {
        return ContextCompat.checkSelfPermission(context, Manifest.permission.ACCESS_FINE_LOCATION) == PackageManager.PERMISSION_GRANTED
            || ContextCompat.checkSelfPermission(context, Manifest.permission.ACCESS_COARSE_LOCATION) == PackageManager.PERMISSION_GRANTED;
    }

    static String readCurrentWifiSsid(Context context) {
        if (!hasLocationPermission(context)) return "";
        try {
            WifiManager wm = (WifiManager) context.getApplicationContext().getSystemService(Context.WIFI_SERVICE);
            if (wm == null) return "";
            @SuppressWarnings("deprecation")
            WifiInfo info = wm.getConnectionInfo();
            if (info == null) return "";
            String ssid = info.getSSID();
            if (ssid == null || ssid.isEmpty() || "<unknown ssid>".equalsIgnoreCase(ssid)) return "";
            if (ssid.startsWith("\"") && ssid.endsWith("\"") && ssid.length() >= 2) {
                ssid = ssid.substring(1, ssid.length() - 1);
            }
            return ssid.trim();
        } catch (Throwable ignored) {
            return "";
        }
    }

    static Location readBestLastLocation(Context context) {
        if (!hasLocationPermission(context)) return null;
        try {
            LocationManager lm = (LocationManager) context.getSystemService(Context.LOCATION_SERVICE);
            if (lm == null) return null;
            Location best = null;
            for (String provider : lm.getProviders(true)) {
                try {
                    Location l = lm.getLastKnownLocation(provider);
                    if (l == null) continue;
                    if (best == null || l.getTime() > best.getTime() - 120_000L && l.getAccuracy() < best.getAccuracy()) {
                        best = l;
                    }
                } catch (SecurityException ignored) {}
            }
            return best;
        } catch (Throwable ignored) {
            return null;
        }
    }

    @Override public void onCreate() {
        super.onCreate();
        prefs = new AttendancePrefs(this);
        handler = new Handler(Looper.getMainLooper());
        startQuietForeground();
        registerWifiCallback();
        registerLocationUpdates();
        running = true;
        handler.post(periodicCheck);
    }

    @Override public int onStartCommand(Intent intent, int flags, int startId) {
        if (!prefs.isEnabled() || !hasLocationPermission(this)) {
            stopSelf();
            return START_NOT_STICKY;
        }
        checkCurrentState("start");
        return START_STICKY;
    }

    @Override public IBinder onBind(Intent intent) {
        return null;
    }

    @Override public void onDestroy() {
        running = false;
        if (handler != null) handler.removeCallbacksAndMessages(null);
        if (connectivityManager != null && wifiCallback != null) {
            try { connectivityManager.unregisterNetworkCallback(wifiCallback); } catch (Throwable ignored) {}
        }
        if (locationManager != null && locationListener != null) {
            try { locationManager.removeUpdates(locationListener); } catch (Throwable ignored) {}
        }
        super.onDestroy();
    }

    private void startQuietForeground() {
        NotificationManager nm = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && nm != null) {
            NotificationChannel ch = new NotificationChannel(CHANNEL_ID, "Famila 考勤感知", NotificationManager.IMPORTANCE_MIN);
            ch.setShowBadge(false);
            ch.enableLights(false);
            ch.enableVibration(false);
            ch.setSound(null, null);
            nm.createNotificationChannel(ch);
        }
        Intent open = new Intent(this, ChatActivity.class);
        int piFlags = Build.VERSION.SDK_INT >= Build.VERSION_CODES.M ? PendingIntent.FLAG_IMMUTABLE : 0;
        PendingIntent pi = PendingIntent.getActivity(this, 0, open, piFlags);
        Notification.Builder builder = Build.VERSION.SDK_INT >= Build.VERSION_CODES.O
            ? new Notification.Builder(this, CHANNEL_ID)
            : new Notification.Builder(this);
        Notification notif = builder
            .setContentTitle("Famila 考勤感知")
            .setContentText("正在静默监测上下班状态")
            .setSmallIcon(android.R.drawable.ic_menu_mylocation)
            .setContentIntent(pi)
            .setOngoing(true)
            .build();
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            startForeground(NOTIF_ID, notif, ServiceInfo.FOREGROUND_SERVICE_TYPE_LOCATION);
        } else {
            startForeground(NOTIF_ID, notif);
        }
    }

    private void registerWifiCallback() {
        try {
            connectivityManager = (ConnectivityManager) getSystemService(Context.CONNECTIVITY_SERVICE);
            if (connectivityManager == null) return;
            NetworkRequest req = new NetworkRequest.Builder()
                .addTransportType(NetworkCapabilities.TRANSPORT_WIFI)
                .build();
            wifiCallback = new ConnectivityManager.NetworkCallback() {
                @Override public void onAvailable(Network network) {
                    handler.postDelayed(() -> checkCurrentState("wifi"), 1500);
                }
                @Override public void onCapabilitiesChanged(Network network, NetworkCapabilities caps) {
                    handler.post(() -> checkCurrentState("wifi"));
                }
                @Override public void onLost(Network network) {
                    handler.postDelayed(() -> checkCurrentState("wifi"), 2000);
                }
            };
            connectivityManager.registerNetworkCallback(req, wifiCallback);
        } catch (Throwable t) {
            Log.w("FamilaAttendance", "Wi-Fi callback failed", t);
        }
    }

    private void registerLocationUpdates() {
        if (!hasLocationPermission(this)) return;
        try {
            locationManager = (LocationManager) getSystemService(Context.LOCATION_SERVICE);
            if (locationManager == null) return;
            locationListener = new LocationListener() {
                @Override public void onLocationChanged(Location location) {
                    evaluateLocation(location);
                }
                @Override public void onStatusChanged(String provider, int status, Bundle extras) {}
                @Override public void onProviderEnabled(String provider) {}
                @Override public void onProviderDisabled(String provider) {}
            };
            if (locationManager.isProviderEnabled(LocationManager.NETWORK_PROVIDER)) {
                locationManager.requestLocationUpdates(LocationManager.NETWORK_PROVIDER, 180_000L, 60f, locationListener, Looper.getMainLooper());
            }
            if (locationManager.isProviderEnabled(LocationManager.PASSIVE_PROVIDER)) {
                locationManager.requestLocationUpdates(LocationManager.PASSIVE_PROVIDER, 120_000L, 50f, locationListener, Looper.getMainLooper());
            }
        } catch (Throwable t) {
            Log.w("FamilaAttendance", "Location updates unavailable", t);
        }
    }

    private boolean isOfficeWifiConnected() {
        List<String> targets = prefs.getOfficeWifiSsids();
        if (targets.isEmpty()) return false;
        String current = readCurrentWifiSsid(this);
        if (current.isEmpty()) return false;
        for (String target : targets) {
            if (target.equalsIgnoreCase(current)) return true;
        }
        return false;
    }

    private Boolean isInsideGeofence(Location loc) {
        if (!prefs.hasOfficeLocation() || loc == null) return null;
        // Ignore very stale (>15 min) or wildly inaccurate (>600m) location fixes.
        if (System.currentTimeMillis() - loc.getTime() > 15 * 60_000L || loc.getAccuracy() > 600f) return null;
        float[] dist = new float[1];
        Location.distanceBetween(loc.getLatitude(), loc.getLongitude(), prefs.getOfficeLat(), prefs.getOfficeLng(), dist);
        return dist[0] <= prefs.getOfficeRadiusMeters();
    }

    private void checkCurrentState(String trigger) {
        if (!prefs.isEnabled()) return;
        boolean wifiMatch = isOfficeWifiConnected();
        if (wifiMatch) {
            handlePresence(true, "wifi");
            return;
        }
        Location loc = readBestLastLocation(this);
        Boolean inFence = isInsideGeofence(loc);
        if (inFence != null) {
            handlePresence(inFence, "geofence");
        } else if (!prefs.getOfficeWifiSsids().isEmpty() && !prefs.hasOfficeLocation()) {
            // Wi-Fi-only configuration: disconnecting means left.
            handlePresence(false, "wifi");
        }
    }

    private void evaluateLocation(Location loc) {
        if (!prefs.isEnabled()) return;
        if (isOfficeWifiConnected()) {
            handlePresence(true, "wifi");
            return;
        }
        Boolean inFence = isInsideGeofence(loc);
        if (inFence != null) {
            handlePresence(inFence, "geofence");
        }
    }

    private synchronized void handlePresence(boolean inOffice, String baseSource) {
        long now = System.currentTimeMillis();
        boolean wasAtOffice = prefs.isAtOffice();
        long pendingLeaveAt = prefs.getPendingLeaveAt();

        if (inOffice) {
            if (pendingLeaveAt > 0L) {
                // Returned before 40-minute debounce (e.g. lunch or dinner break) -> cancel pending leave.
                prefs.clearPendingLeave();
                prefs.setAtOffice(true);
                JSONObject enterEvent = AttendanceClient.buildEvent("enter", baseSource, now, now, 0L, "return_within_debounce");
                AttendanceClient.enqueueAndFlush(this, enterEvent, null);
                return;
            }
            if (!wasAtOffice) {
                prefs.setAtOffice(true);
                prefs.clearPendingLeave();
                long walletTs = WalletUsageHelper.findRecentWalletLaunch(this, prefs.getWalletPackages(), now, 5 * 60_000L, 60_000L);
                long eventAt = walletTs > 0L ? walletTs : now;
                String source = walletTs > 0L ? (baseSource + "+wallet") : baseSource;
                JSONObject ev = AttendanceClient.buildEvent("enter", source, eventAt, now, walletTs, null);
                AttendanceClient.enqueueAndFlush(this, ev, null);
            }
        } else {
            if (wasAtOffice && pendingLeaveAt == 0L) {
                // Capture wallet launch timestamp near departure right now before UsageEvents ages out.
                long walletTs = WalletUsageHelper.findRecentWalletLaunch(this, prefs.getWalletPackages(), now, 5 * 60_000L, 60_000L);
                prefs.setPendingLeave(now, walletTs, baseSource);
                // Also notify server of pending leave so dashboard immediately shows "离场确认中".
                long eventAt = walletTs > 0L ? walletTs : now;
                String source = walletTs > 0L ? (baseSource + "+wallet") : baseSource;
                JSONObject ev = AttendanceClient.buildEvent("leave", source, eventAt, now, walletTs, "pending_debounce");
                AttendanceClient.enqueueAndFlush(this, ev, null);
            } else {
                settlePendingLeaveIfDue();
            }
        }
    }

    private synchronized void settlePendingLeaveIfDue() {
        long pendingLeaveAt = prefs.getPendingLeaveAt();
        if (pendingLeaveAt <= 0L) return;
        long debounceMs = prefs.getLeaveDebounceMinutes() * 60_000L;
        long now = System.currentTimeMillis();
        if (now - pendingLeaveAt < debounceMs) return;

        // Re-check wallet window around departure one last time if we hadn't calibrated yet.
        long cal = prefs.getPendingLeaveCalibratedAt();
        if (cal <= 0L) {
            cal = WalletUsageHelper.findRecentWalletLaunch(this, prefs.getWalletPackages(), pendingLeaveAt, 5 * 60_000L, 2 * 60_000L);
        }
        String baseSrc = prefs.getPendingLeaveSource();
        if (baseSrc.isEmpty()) baseSrc = "geofence";
        String finalSource = cal > 0L ? (baseSrc + "+wallet") : baseSrc;
        long finalAt = cal > 0L ? cal : pendingLeaveAt;

        prefs.setAtOffice(false);
        prefs.clearPendingLeave();
        JSONObject ev = AttendanceClient.buildEvent("leave", finalSource, finalAt, pendingLeaveAt, cal, "settled_after_debounce");
        AttendanceClient.enqueueAndFlush(this, ev, null);
    }
}

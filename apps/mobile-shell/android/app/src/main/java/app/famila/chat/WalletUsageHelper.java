package app.famila.chat;

import android.app.AppOpsManager;
import android.app.usage.UsageEvents;
import android.app.usage.UsageStatsManager;
import android.content.Context;
import android.content.pm.PackageManager;
import android.os.Build;
import android.os.Process;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.List;
import java.util.Set;

/**
 * Queries Android UsageStats ONLY inside a short window around an office Wi-Fi/geofence transition
 * to calibrate arrival/departure to the exact second the system wallet NFC card UI appeared.
 */
final class WalletUsageHelper {
    static boolean hasUsagePermission(Context context) {
        try {
            AppOpsManager ops = (AppOpsManager) context.getSystemService(Context.APP_OPS_SERVICE);
            if (ops == null) return false;
            int mode = Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q
                ? ops.unsafeCheckOpNoThrow(AppOpsManager.OPSTR_GET_USAGE_STATS, Process.myUid(), context.getPackageName())
                : ops.checkOpNoThrow(AppOpsManager.OPSTR_GET_USAGE_STATS, Process.myUid(), context.getPackageName());
            return mode == AppOpsManager.MODE_ALLOWED;
        } catch (Throwable ignored) {
            return false;
        }
    }

    static List<String> listInstalledWallets(Context context, List<String> candidates) {
        List<String> installed = new ArrayList<>();
        PackageManager pm = context.getPackageManager();
        for (String pkg : candidates) {
            try {
                pm.getPackageInfo(pkg, 0);
                installed.add(pkg);
            } catch (Throwable ignored) {}
        }
        return installed;
    }

    /**
     * Find the wallet foreground timestamp closest to triggerAtMs within [triggerAtMs - backMs, triggerAtMs + forwardMs].
     * Returns 0 if unavailable or no matching wallet launch occurred in the window.
     */
    static long findRecentWalletLaunch(Context context, List<String> walletPackages, long triggerAtMs, long backMs, long forwardMs) {
        if (walletPackages == null || walletPackages.isEmpty() || !hasUsagePermission(context)) return 0L;
        try {
            UsageStatsManager usm = (UsageStatsManager) context.getSystemService(Context.USAGE_STATS_SERVICE);
            if (usm == null) return 0L;
            Set<String> targets = new HashSet<>(walletPackages);
            long start = Math.max(0L, triggerAtMs - backMs);
            long end = triggerAtMs + forwardMs;
            UsageEvents events = usm.queryEvents(start, end);
            if (events == null) return 0L;
            UsageEvents.Event ev = new UsageEvents.Event();
            long bestTs = 0L;
            long bestDist = Long.MAX_VALUE;
            while (events.hasNextEvent()) {
                events.getNextEvent(ev);
                int type = ev.getEventType();
                boolean foreground = type == UsageEvents.Event.MOVE_TO_FOREGROUND
                    || (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q && type == UsageEvents.Event.ACTIVITY_RESUMED);
                if (!foreground) continue;
                String pkg = ev.getPackageName();
                if (pkg == null || !targets.contains(pkg)) continue;
                long ts = ev.getTimeStamp();
                long dist = Math.abs(triggerAtMs - ts);
                if (dist < bestDist) {
                    bestDist = dist;
                    bestTs = ts;
                }
            }
            return bestTs;
        } catch (Throwable ignored) {
            return 0L;
        }
    }
}

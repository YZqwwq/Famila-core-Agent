package app.famila.chat;

import android.content.Context;
import android.content.SharedPreferences;
import org.json.JSONArray;
import org.json.JSONObject;
import java.util.ArrayList;
import java.util.List;

final class AttendancePrefs {
    private static final String FILE = "famila_attendance_v1";
    private static final String KEY_CONFIG = "config_json";
    private static final String KEY_QUEUE = "event_queue";
    private static final String KEY_AT_OFFICE = "at_office";
    private static final String KEY_PENDING_LEAVE_AT = "pending_leave_at";
    private static final String KEY_PENDING_LEAVE_CAL = "pending_leave_cal";
    private static final String KEY_PENDING_LEAVE_SRC = "pending_leave_src";

    private final SharedPreferences sp;

    AttendancePrefs(Context context) {
        this.sp = context.getApplicationContext().getSharedPreferences(FILE, Context.MODE_PRIVATE);
    }

    synchronized void saveConfigJson(String json) {
        if (json == null || json.trim().isEmpty()) return;
        sp.edit().putString(KEY_CONFIG, json).apply();
    }

    synchronized JSONObject getConfig() {
        String raw = sp.getString(KEY_CONFIG, null);
        if (raw == null || raw.isEmpty()) return new JSONObject();
        try {
            return new JSONObject(raw);
        } catch (Exception e) {
            return new JSONObject();
        }
    }

    boolean isEnabled() {
        return getConfig().optBoolean("enabled", false);
    }

    int getLeaveDebounceMinutes() {
        int v = getConfig().optInt("leaveDebounceMinutes", 40);
        return Math.max(5, Math.min(180, v));
    }

    List<String> getOfficeWifiSsids() {
        return readStringList(getConfig().optJSONArray("officeWifiSsids"));
    }

    boolean hasOfficeLocation() {
        JSONObject c = getConfig();
        return !c.isNull("officeLat") && !c.isNull("officeLng")
            && Double.isFinite(c.optDouble("officeLat", Double.NaN))
            && Double.isFinite(c.optDouble("officeLng", Double.NaN));
    }

    double getOfficeLat() {
        return getConfig().optDouble("officeLat", Double.NaN);
    }

    double getOfficeLng() {
        return getConfig().optDouble("officeLng", Double.NaN);
    }

    int getOfficeRadiusMeters() {
        int r = getConfig().optInt("officeRadiusMeters", 200);
        return Math.max(50, Math.min(2000, r));
    }

    List<String> getWalletPackages() {
        List<String> list = readStringList(getConfig().optJSONArray("walletPackages"));
        if (!list.isEmpty()) return list;
        List<String> defaults = new ArrayList<>();
        defaults.add("com.finshell.wallet");
        defaults.add("com.coloros.wallet");
        defaults.add("com.heytap.wallet");
        defaults.add("com.oplus.wallet");
        defaults.add("com.miui.tsmclient");
        defaults.add("com.mipay.wallet");
        defaults.add("com.huawei.wallet");
        defaults.add("com.hihonor.wallet");
        defaults.add("com.vivo.wallet");
        defaults.add("com.samsung.android.spay");
        return defaults;
    }

    List<String> getNfcCardUids() {
        return readStringList(getConfig().optJSONArray("nfcCardUids"));
    }

    synchronized boolean isAtOffice() {
        return sp.getBoolean(KEY_AT_OFFICE, false);
    }

    synchronized void setAtOffice(boolean value) {
        sp.edit().putBoolean(KEY_AT_OFFICE, value).apply();
    }

    synchronized long getPendingLeaveAt() {
        return sp.getLong(KEY_PENDING_LEAVE_AT, 0L);
    }

    synchronized long getPendingLeaveCalibratedAt() {
        return sp.getLong(KEY_PENDING_LEAVE_CAL, 0L);
    }

    synchronized String getPendingLeaveSource() {
        return sp.getString(KEY_PENDING_LEAVE_SRC, "");
    }

    synchronized void setPendingLeave(long leaveAt, long calibratedAt, String source) {
        sp.edit()
            .putLong(KEY_PENDING_LEAVE_AT, leaveAt)
            .putLong(KEY_PENDING_LEAVE_CAL, calibratedAt)
            .putString(KEY_PENDING_LEAVE_SRC, source == null ? "" : source)
            .apply();
    }

    synchronized void clearPendingLeave() {
        sp.edit()
            .remove(KEY_PENDING_LEAVE_AT)
            .remove(KEY_PENDING_LEAVE_CAL)
            .remove(KEY_PENDING_LEAVE_SRC)
            .apply();
    }

    synchronized void enqueueEvent(JSONObject event) {
        JSONArray queue = getQueue();
        queue.put(event);
        while (queue.length() > 60) {
            queue.remove(0);
        }
        sp.edit().putString(KEY_QUEUE, queue.toString()).apply();
    }

    synchronized JSONArray getQueue() {
        String raw = sp.getString(KEY_QUEUE, "[]");
        try {
            return new JSONArray(raw);
        } catch (Exception e) {
            return new JSONArray();
        }
    }

    synchronized void saveQueue(JSONArray queue) {
        sp.edit().putString(KEY_QUEUE, queue.toString()).apply();
    }

    synchronized int getQueueSize() {
        return getQueue().length();
    }

    private static List<String> readStringList(JSONArray arr) {
        List<String> out = new ArrayList<>();
        if (arr == null) return out;
        for (int i = 0; i < arr.length(); i++) {
            String s = arr.optString(i, "").trim();
            if (!s.isEmpty()) out.add(s);
        }
        return out;
    }
}

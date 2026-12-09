package app.famila.chat;

import android.app.Activity;
import android.content.res.Configuration;
import android.graphics.Color;
import android.os.Build;
import android.os.Bundle;
import android.net.Uri;
import android.view.Gravity;
import android.view.View;
import android.view.Window;
import android.view.WindowInsetsController;
import android.webkit.*;
import android.widget.*;

public final class ChatActivity extends Activity {
    private WebView web;
    private AppUpdate updater;

    private boolean isDarkMode() {
        return (getResources().getConfiguration().uiMode & Configuration.UI_MODE_NIGHT_MASK) == Configuration.UI_MODE_NIGHT_YES;
    }

    private void applySystemBarAppearance() {
        try {
            Window window = getWindow();
            if (window == null) return;
            boolean dark = isDarkMode();
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                WindowInsetsController controller = window.getInsetsController();
                if (controller != null) {
                    int mask = WindowInsetsController.APPEARANCE_LIGHT_STATUS_BARS | WindowInsetsController.APPEARANCE_LIGHT_NAVIGATION_BARS;
                    controller.setSystemBarsAppearance(dark ? 0 : mask, mask);
                }
            }
        } catch (Throwable ignored) {
            // Declarative XML theme already sets status/navigation bar contrast safely.
        }
    }

    @Override public void onCreate(Bundle saved) {
        super.onCreate(saved);
        Uri origin = Uri.parse(getString(R.string.mobile_origin));
        FrameLayout root = new FrameLayout(this);
        root.setFitsSystemWindows(true);
        int bg = isDarkMode() ? Color.parseColor("#111318") : Color.WHITE;
        root.setBackgroundColor(bg);
        web = new WebView(this);
        web.setBackgroundColor(bg);
        root.addView(web);
        Button retry = new Button(this);
        retry.setText("连接失败，点此重试");
        root.addView(retry, new FrameLayout.LayoutParams(-2, -2, Gravity.CENTER));
        setContentView(root);
        root.post(this::applySystemBarAppearance);
        retry.setText("正在连接 Famila…");
        retry.setOnClickListener(v -> { retry.setText("正在连接 Famila…"); web.loadUrl(origin.toString()); });
        web.getSettings().setJavaScriptEnabled(true);
        web.getSettings().setDomStorageEnabled(true);
        web.getSettings().setAllowFileAccess(false);
        web.getSettings().setAllowContentAccess(false);
        web.getSettings().setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        updater = new AppUpdate(this, origin);
        web.getSettings().setUserAgentString(web.getSettings().getUserAgentString() + " FamilaAndroid/ManualUpdate");
        web.setWebViewClient(new WebViewClient() {
            private boolean failed;
            private final Runnable timeout = () -> showError("连接超时");
            private void showError(String message) {
                failed = true;
                web.removeCallbacks(timeout);
                retry.setText(message + "，点此重试");
                retry.setVisibility(View.VISIBLE);
            }
            @Override public void onPageStarted(WebView view, String url, android.graphics.Bitmap icon) {
                failed = false;
                retry.setText("正在连接 Famila…");
                retry.setVisibility(View.VISIBLE);
                web.removeCallbacks(timeout);
                web.postDelayed(timeout, 20000);
            }
            @Override public void onPageCommitVisible(WebView view, String url) {
                web.removeCallbacks(timeout);
                if (!failed) retry.setVisibility(View.GONE);
            }
            @Override public void onReceivedSslError(WebView view, SslErrorHandler handler, android.net.http.SslError error) {
                handler.cancel();
                showError("安全连接失败，请检查设备时间及应用版本");
            }
            @Override public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                Uri url = request.getUrl();
                boolean foreign = !"https".equals(url.getScheme()) || !origin.getHost().equalsIgnoreCase(url.getHost()) ||
                    (origin.getPort() < 0 ? 443 : origin.getPort()) != (url.getPort() < 0 ? 443 : url.getPort());
                if (!foreign && "/updates/check".equals(url.getPath()) && request.isForMainFrame()) {
                    updater.check(true);
                    return true;
                }
                return foreign;
            }
            @Override public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError error) {
                if (request.isForMainFrame()) showError("连接失败（" + error.getErrorCode() + "）");
            }
        });
        web.loadUrl(origin.toString());
        updater.check(false);
    }

    @Override protected void onActivityResult(int request, int result, android.content.Intent data) {
        super.onActivityResult(request, result, data);
        if (request == 701 && updater != null) updater.resumeInstallation();
    }

    @Override protected void onDestroy() {
        if (web != null) web.destroy();
        super.onDestroy();
    }
}

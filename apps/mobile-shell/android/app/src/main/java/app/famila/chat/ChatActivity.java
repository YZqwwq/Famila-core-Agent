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
import android.view.WindowManager;
import android.webkit.*;
import android.widget.*;

public final class ChatActivity extends Activity {
    private WebView web;
    private AppUpdate updater;
    private void applySystemBarAppearance() {
        Window window = getWindow();
        if (window == null) return;
        boolean dark = (getResources().getConfiguration().uiMode & Configuration.UI_MODE_NIGHT_MASK) == Configuration.UI_MODE_NIGHT_YES;
        int barColor = dark ? Color.parseColor("#111318") : Color.WHITE;
        window.addFlags(WindowManager.LayoutParams.FLAG_DRAWS_SYSTEM_BAR_BACKGROUNDS);
        window.setStatusBarColor(barColor);
        window.setNavigationBarColor(barColor);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            WindowInsetsController controller = window.getInsetsController();
            if (controller != null) {
                int mask = WindowInsetsController.APPEARANCE_LIGHT_STATUS_BARS | WindowInsetsController.APPEARANCE_LIGHT_NAVIGATION_BARS;
                controller.setSystemBarsAppearance(dark ? 0 : mask, mask);
            }
        } else if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
            View decor = window.getDecorView();
            int flags = decor.getSystemUiVisibility();
            if (dark) {
                flags &= ~View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR;
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) flags &= ~View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR;
            } else {
                flags |= View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR;
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) flags |= View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR;
            }
            decor.setSystemUiVisibility(flags);
        }
    }
    @Override public void onCreate(Bundle saved) {
        super.onCreate(saved);
        applySystemBarAppearance();
        Uri origin = Uri.parse(getString(R.string.mobile_origin));
        FrameLayout root = new FrameLayout(this);
        root.setFitsSystemWindows(true);
        boolean dark = (getResources().getConfiguration().uiMode & Configuration.UI_MODE_NIGHT_MASK) == Configuration.UI_MODE_NIGHT_YES;
        root.setBackgroundColor(dark ? Color.parseColor("#111318") : Color.WHITE);
        web = new WebView(this);
        web.setBackgroundColor(dark ? Color.parseColor("#111318") : Color.WHITE);
        root.addView(web);
        Button retry = new Button(this);
        retry.setText("连接失败，点此重试");
        root.addView(retry, new FrameLayout.LayoutParams(-2, -2, Gravity.CENTER));
        setContentView(root);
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
        super.onActivityResult(request,result,data);
        if (request == 701) updater.resumeInstallation();
    }
    @Override protected void onDestroy() { web.destroy(); super.onDestroy(); }
}

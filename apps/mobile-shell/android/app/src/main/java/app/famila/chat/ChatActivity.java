package app.famila.chat;

import android.app.Activity;
import android.os.Bundle;
import android.net.Uri;
import android.view.Gravity;
import android.view.View;
import android.webkit.*;
import android.widget.*;

public final class ChatActivity extends Activity {
    private WebView web;
    private AppUpdate updater;
    @Override public void onCreate(Bundle saved) {
        super.onCreate(saved);
        Uri origin = Uri.parse(getString(R.string.mobile_origin));
        FrameLayout root = new FrameLayout(this);
        root.setFitsSystemWindows(true);
        web = new WebView(this);
        root.addView(web);
        Button retry = new Button(this);
        retry.setText("连接失败，点此重试");
        root.addView(retry, new FrameLayout.LayoutParams(-2, -2, Gravity.CENTER));
        setContentView(root);
        retry.setVisibility(View.GONE);
        retry.setOnClickListener(v -> { retry.setVisibility(View.GONE); web.loadUrl(origin.toString()); });
        web.getSettings().setJavaScriptEnabled(true);
        web.getSettings().setDomStorageEnabled(true);
        web.getSettings().setAllowFileAccess(false);
        web.getSettings().setAllowContentAccess(false);
        web.getSettings().setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        web.setWebViewClient(new WebViewClient() {
            @Override public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                Uri url = request.getUrl();
                return !"https".equals(url.getScheme()) || !origin.getHost().equalsIgnoreCase(url.getHost()) ||
                    (origin.getPort() < 0 ? 443 : origin.getPort()) != (url.getPort() < 0 ? 443 : url.getPort());
            }
            @Override public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError error) {
                if (request.isForMainFrame()) retry.setVisibility(View.VISIBLE);
            }
        });
        web.loadUrl(origin.toString());
        updater = new AppUpdate(this, origin);
        updater.check();
    }
    @Override protected void onActivityResult(int request, int result, android.content.Intent data) {
        super.onActivityResult(request,result,data);
        if (request == 701) updater.resumeInstallation();
    }
    @Override protected void onDestroy() { web.destroy(); super.onDestroy(); }
}

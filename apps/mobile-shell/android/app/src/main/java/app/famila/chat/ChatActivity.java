package app.famila.chat;

import android.app.Activity;
import android.content.Intent;
import android.provider.MediaStore;
import androidx.core.content.FileProvider;
import java.io.File;
import java.util.ArrayList;
import android.content.res.Configuration;
import android.graphics.Color;
import android.graphics.Typeface;
import android.graphics.drawable.GradientDrawable;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.util.TypedValue;
import android.view.Gravity;
import android.view.View;
import android.view.Window;
import android.view.WindowInsetsController;
import android.webkit.*;
import android.widget.*;
import android.window.OnBackInvokedCallback;
import android.window.OnBackInvokedDispatcher;

public final class ChatActivity extends Activity {
    private WebView web;
    private AppUpdate updater;
    private ValueCallback<Uri[]> imageCallback;
    private File cameraFile;
    private Uri cameraUri;
    private OnBackInvokedCallback backCallback;
    private static final int PICK_IMAGES = 702;

    private void handleBackNavigation() {
        if (web == null) {
            finish();
            return;
        }
        web.evaluateJavascript(
            "(function(){try{return window.__familaHandleBack?Boolean(window.__familaHandleBack()):false;}catch(e){return false;}})()",
            value -> {
                if ("true".equals(value)) return;
                if (web.canGoBack()) {
                    web.goBack();
                } else {
                    finish();
                }
            }
        );
    }

    @SuppressWarnings("deprecation")
    @Override public void onBackPressed() {
        handleBackNavigation();
    }

    private boolean isDarkMode() {
        return (getResources().getConfiguration().uiMode & Configuration.UI_MODE_NIGHT_MASK) == Configuration.UI_MODE_NIGHT_YES;
    }

    private int dp(int value) {
        return Math.round(TypedValue.applyDimension(TypedValue.COMPLEX_UNIT_DIP, value, getResources().getDisplayMetrics()));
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
        boolean dark = isDarkMode();
        int bgColor = dark ? Color.parseColor("#111318") : Color.WHITE;
        int inkColor = dark ? Color.parseColor("#F3F5F8") : Color.parseColor("#111318");
        int mutedColor = dark ? Color.parseColor("#8B94A3") : Color.parseColor("#727986");
        int pillBg = dark ? Color.parseColor("#F3F5F8") : Color.parseColor("#111318");
        int pillInk = dark ? Color.parseColor("#111318") : Color.WHITE;

        FrameLayout root = new FrameLayout(this);
        root.setFitsSystemWindows(true);
        root.setBackgroundColor(bgColor);

        web = new WebView(this);
        web.setBackgroundColor(bgColor);
        root.addView(web, new FrameLayout.LayoutParams(-1, -1));

        // Minimal modern splash & error overlay: calm brand orb on cold launch, clean retry pill only on failure.
        LinearLayout overlay = new LinearLayout(this);
        overlay.setOrientation(LinearLayout.VERTICAL);
        overlay.setGravity(Gravity.CENTER);
        overlay.setBackgroundColor(bgColor);
        overlay.setPadding(dp(32), dp(32), dp(32), dp(32));

        TextView brandOrb = new TextView(this);
        brandOrb.setText("F");
        brandOrb.setTextColor(Color.WHITE);
        brandOrb.setTextSize(TypedValue.COMPLEX_UNIT_SP, 24);
        brandOrb.setTypeface(Typeface.DEFAULT_BOLD);
        brandOrb.setGravity(Gravity.CENTER);
        GradientDrawable orbBg = new GradientDrawable(
            GradientDrawable.Orientation.TL_BR,
            new int[] { Color.parseColor("#5C7CFA"), Color.parseColor("#3B5BDB"), Color.parseColor("#6741D9") }
        );
        orbBg.setCornerRadius(dp(18));
        brandOrb.setBackground(orbBg);
        LinearLayout.LayoutParams orbParams = new LinearLayout.LayoutParams(dp(56), dp(56));
        overlay.addView(brandOrb, orbParams);

        TextView errorMsg = new TextView(this);
        errorMsg.setTextColor(mutedColor);
        errorMsg.setTextSize(TypedValue.COMPLEX_UNIT_SP, 14);
        errorMsg.setGravity(Gravity.CENTER);
        errorMsg.setVisibility(View.GONE);
        LinearLayout.LayoutParams msgParams = new LinearLayout.LayoutParams(-2, -2);
        msgParams.topMargin = dp(16);
        overlay.addView(errorMsg, msgParams);

        TextView retryPill = new TextView(this);
        retryPill.setText("重新连接");
        retryPill.setTextColor(pillInk);
        retryPill.setTextSize(TypedValue.COMPLEX_UNIT_SP, 14);
        retryPill.setTypeface(Typeface.DEFAULT_BOLD);
        retryPill.setGravity(Gravity.CENTER);
        retryPill.setPadding(dp(22), dp(10), dp(22), dp(10));
        GradientDrawable pillBgDrawable = new GradientDrawable();
        pillBgDrawable.setColor(pillBg);
        pillBgDrawable.setCornerRadius(dp(999));
        retryPill.setBackground(pillBgDrawable);
        retryPill.setVisibility(View.GONE);
        LinearLayout.LayoutParams pillParams = new LinearLayout.LayoutParams(-2, -2);
        pillParams.topMargin = dp(14);
        overlay.addView(retryPill, pillParams);

        root.addView(overlay, new FrameLayout.LayoutParams(-1, -1));
        setContentView(root);
        root.post(this::applySystemBarAppearance);

        retryPill.setOnClickListener(v -> {
            errorMsg.setVisibility(View.GONE);
            retryPill.setVisibility(View.GONE);
            overlay.setAlpha(1f);
            overlay.setVisibility(View.VISIBLE);
            web.loadUrl(origin.toString());
        });

        web.getSettings().setJavaScriptEnabled(true);
        web.getSettings().setDomStorageEnabled(true);
        web.getSettings().setAllowFileAccess(false);
        web.getSettings().setAllowContentAccess(false);
        web.getSettings().setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        updater = new AppUpdate(this, origin);
        web.getSettings().setUserAgentString(web.getSettings().getUserAgentString() + " FamilaAndroid/ManualUpdate");
        web.setWebChromeClient(new WebChromeClient() {
            @Override public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> callback, FileChooserParams params) {
                Uri current = Uri.parse(view.getUrl() == null ? "" : view.getUrl());
                if (!"https".equals(current.getScheme()) || !origin.getAuthority().equals(current.getAuthority())) {
                    callback.onReceiveValue(null);
                    return true;
                }
                if (imageCallback != null) imageCallback.onReceiveValue(null);
                imageCallback = callback;
                boolean allowMultiple = params != null && params.getMode() == FileChooserParams.MODE_OPEN_MULTIPLE;

                Intent gallery = new Intent(Intent.ACTION_PICK, MediaStore.Images.Media.EXTERNAL_CONTENT_URI);
                gallery.setType("image/*");
                if (allowMultiple) gallery.putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true);

                Intent photoPicker = null;
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                    photoPicker = new Intent(MediaStore.ACTION_PICK_IMAGES);
                    photoPicker.setType("image/*");
                    if (allowMultiple) {
                        int maxPick = Math.min(4, MediaStore.getPickImagesMaxLimit());
                        if (maxPick > 1) photoPicker.putExtra(MediaStore.EXTRA_PICK_IMAGES_MAX, maxPick);
                    }
                    if (getPackageManager().resolveActivity(photoPicker, 0) == null) photoPicker = null;
                }

                Intent documents = new Intent(Intent.ACTION_OPEN_DOCUMENT)
                    .addCategory(Intent.CATEGORY_OPENABLE)
                    .setType("image/*");
                if (allowMultiple) documents.putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true);

                boolean hasGallery = getPackageManager().resolveActivity(gallery, 0) != null;
                Intent primary;
                ArrayList<Intent> extras = new ArrayList<>();
                if (allowMultiple && photoPicker != null) {
                    primary = photoPicker;
                    if (hasGallery) extras.add(gallery);
                    extras.add(documents);
                } else if (hasGallery) {
                    primary = gallery;
                    extras.add(documents);
                } else if (photoPicker != null) {
                    primary = photoPicker;
                    extras.add(documents);
                } else {
                    primary = documents;
                }

                cameraUri = null;
                cameraFile = null;
                if (allowMultiple) {
                    try {
                        File dir = new File(getCacheDir(), "camera");
                        dir.mkdirs();
                        File[] previous = dir.listFiles();
                        if (previous != null) for (File f : previous) if (f.lastModified() < System.currentTimeMillis() - 86400000L) f.delete();
                        cameraFile = File.createTempFile("photo-", ".jpg", dir);
                        cameraUri = FileProvider.getUriForFile(ChatActivity.this, getPackageName() + ".updates", cameraFile);
                        Intent camera = new Intent(MediaStore.ACTION_IMAGE_CAPTURE)
                            .putExtra(MediaStore.EXTRA_OUTPUT, cameraUri)
                            .addFlags(Intent.FLAG_GRANT_WRITE_URI_PERMISSION | Intent.FLAG_GRANT_READ_URI_PERMISSION);
                        extras.add(camera);
                    } catch (Exception ignored) { cameraUri = null; }
                }

                Intent chooser = Intent.createChooser(primary, allowMultiple ? "从相册选图或拍照" : "从相册选择表情包");
                if (!extras.isEmpty()) {
                    chooser.putExtra(Intent.EXTRA_INITIAL_INTENTS, extras.toArray(new Intent[0]));
                }
                try { startActivityForResult(chooser, PICK_IMAGES); }
                catch (android.content.ActivityNotFoundException e) { imageCallback.onReceiveValue(null); imageCallback = null; }
                return true;
            }
        });
        web.setWebViewClient(new WebViewClient() {
            private boolean failed;
            private boolean hasLoadedOnce;
            private final Runnable timeout = () -> showError("连接超时，请检查网络");

            private void hideOverlay() {
                if (overlay.getVisibility() != View.VISIBLE) return;
                overlay.animate().alpha(0f).setDuration(160).withEndAction(() -> {
                    overlay.setVisibility(View.GONE);
                    overlay.setAlpha(1f);
                }).start();
            }

            private void showError(String message) {
                failed = true;
                web.removeCallbacks(timeout);
                overlay.animate().cancel();
                overlay.setAlpha(1f);
                overlay.setVisibility(View.VISIBLE);
                errorMsg.setText(message);
                errorMsg.setVisibility(View.VISIBLE);
                retryPill.setVisibility(View.VISIBLE);
            }

            @Override public void onPageStarted(WebView view, String url, android.graphics.Bitmap icon) {
                failed = false;
                errorMsg.setVisibility(View.GONE);
                retryPill.setVisibility(View.GONE);
                // Show calm minimal orb only on cold start (not during normal in-app page switches).
                if (!hasLoadedOnce) {
                    overlay.setAlpha(1f);
                    overlay.setVisibility(View.VISIBLE);
                }
                web.removeCallbacks(timeout);
                web.postDelayed(timeout, 20000);
            }

            @Override public void onPageCommitVisible(WebView view, String url) {
                web.removeCallbacks(timeout);
                if (!failed) {
                    hasLoadedOnce = true;
                    hideOverlay();
                }
            }

            @Override public void onReceivedSslError(WebView view, SslErrorHandler handler, android.net.http.SslError error) {
                handler.cancel();
                showError("安全连接失败，请检查设备时间或更新版本");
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
                if (request.isForMainFrame()) showError("无法连接服务（" + error.getErrorCode() + "）");
            }
        });
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            backCallback = this::handleBackNavigation;
            getOnBackInvokedDispatcher().registerOnBackInvokedCallback(
                OnBackInvokedDispatcher.PRIORITY_DEFAULT,
                backCallback
            );
        }
        web.loadUrl(origin.toString());
        updater.check(false);
    }

    @Override protected void onActivityResult(int request, int result, android.content.Intent data) {
        super.onActivityResult(request, result, data);
        if (request == PICK_IMAGES && imageCallback != null) {
            ArrayList<Uri> selected = new ArrayList<>();
            if (result == RESULT_OK) {
                if (data != null && data.getClipData() != null) {
                    for (int i=0; i<data.getClipData().getItemCount(); i++) selected.add(data.getClipData().getItemAt(i).getUri());
                } else if (data != null && data.getData() != null) selected.add(data.getData());
                else if (cameraUri != null && cameraFile.length()>0) selected.add(cameraUri);
            }
            selected.removeIf(uri -> uri == null || !"content".equals(uri.getScheme()) ||
                (getPackageName().concat(".updates").equals(uri.getAuthority()) && !uri.equals(cameraUri)));
            imageCallback.onReceiveValue(selected.isEmpty() ? null : selected.toArray(new Uri[0]));
            imageCallback=null;
            if (cameraFile != null && !selected.contains(cameraUri)) cameraFile.delete();
            cameraUri=null;
        }
        if (request == 701 && updater != null) updater.resumeInstallation();
    }

    @Override protected void onDestroy() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU && backCallback != null) {
            getOnBackInvokedDispatcher().unregisterOnBackInvokedCallback(backCallback);
            backCallback = null;
        }
        if (imageCallback != null) imageCallback.onReceiveValue(null);
        if (web != null) web.destroy();
        super.onDestroy();
    }
}

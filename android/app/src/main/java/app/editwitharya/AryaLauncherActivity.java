package app.editwitharya;

import android.net.Uri;
import com.google.androidbrowserhelper.trusted.LauncherActivity;

/**
 * Ensures any VIEW deep link into editwitharya.app carries app=android and uses the canonical
 * /editor/ path so the hosted editor keeps Android Play app rules active.
 */
public class AryaLauncherActivity extends LauncherActivity {
    private static final String HOST = "editwitharya.app";

    @Override
    protected Uri getLaunchingUrl() {
        Uri uri = super.getLaunchingUrl();
        if (uri == null) return null;
        if (!"https".equalsIgnoreCase(uri.getScheme()) || !HOST.equalsIgnoreCase(uri.getHost())) {
            return uri;
        }
        boolean needsSlash = "/editor".equals(uri.getPath());
        boolean hasAndroidParam = "android".equals(uri.getQueryParameter("app"));
        if (!needsSlash && hasAndroidParam) {
            return uri;
        }
        Uri.Builder builder = uri.buildUpon();
        if (needsSlash) {
            builder.path("/editor/");
        }
        if (uri.getQueryParameter("app") == null) {
            builder.appendQueryParameter("app", "android");
        } else if (!hasAndroidParam) {
            builder.clearQuery();
            for (String name : uri.getQueryParameterNames()) {
                if ("app".equals(name)) continue;
                for (String value : uri.getQueryParameters(name)) {
                    builder.appendQueryParameter(name, value);
                }
            }
            builder.appendQueryParameter("app", "android");
        }
        return builder.build();
    }
}

package ng.name.quickpos;

import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageInfo;
import android.content.pm.PackageManager;
import android.content.pm.Signature;
import android.net.Uri;
import android.os.Build;
import android.provider.Settings;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.security.MessageDigest;
import java.util.Arrays;
import java.util.HashSet;
import java.util.concurrent.atomic.AtomicBoolean;

@CapacitorPlugin(name = "QuickPOSUpdater")
public class QuickPOSUpdaterPlugin extends Plugin {
    private static final String RELEASES_URL = "https://downloads.quickpos.com.ng/releases/";
    private final AtomicBoolean updating = new AtomicBoolean(false);

    @PluginMethod
    public void install(PluginCall call) {
        String version = call.getString("version", "");
        String sha256 = call.getString("sha256", "");
        if (!version.matches("(0|[1-9]\\d*)\\.(0|[1-9]\\d*)\\.(0|[1-9]\\d*)") || !sha256.matches("[a-fA-F0-9]{64}")) {
            call.reject("QuickPOS could not verify this update.");
            return;
        }
        Context context = getContext();
        if (Build.VERSION.SDK_INT >= 26 && !context.getPackageManager().canRequestPackageInstalls()) {
            getActivity().runOnUiThread(() -> {
                try {
                    getActivity().startActivity(new Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:" + context.getPackageName())));
                    call.resolve(new JSObject().put("permissionRequired", true));
                } catch (Exception error) {
                    call.reject("Android settings do not allow QuickPOS to install updates on this device.");
                }
            });
            return;
        }
        if (!updating.compareAndSet(false, true)) {
            call.reject("An update is already downloading.");
            return;
        }
        new Thread(() -> downloadAndInstall(call, version, sha256), "QuickPOS update").start();
    }

    private void downloadAndInstall(PluginCall call, String version, String sha256) {
        File file = null;
        try {
            Context context = getContext();
            File directory = new File(context.getCacheDir(), "quickpos-updates");
            if (!directory.isDirectory() && !directory.mkdirs()) throw new IOException("Update storage unavailable");
            file = File.createTempFile("quickpos-", ".apk", directory);
            download(version, sha256, file);
            validatePackage(context, file, version);
            Uri uri = UpdateFileProvider.getUriForFile(context, context.getPackageName() + ".updates", file);
            File installer = file;
            File[] previousFiles = directory.listFiles();
            if (previousFiles != null) for (File previous : previousFiles) {
                if (!previous.equals(installer) && previous.getName().startsWith("quickpos-") && previous.getName().endsWith(".apk")) {
                    previous.delete();
                }
            }
            getActivity().runOnUiThread(() -> {
                try {
                    Intent intent = new Intent(Intent.ACTION_VIEW)
                        .setDataAndType(uri, "application/vnd.android.package-archive")
                        .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
                    getActivity().startActivity(intent);
                    call.resolve(new JSObject().put("installerOpened", true));
                } catch (Exception error) {
                    installer.delete();
                    call.reject("Android could not open the update installer.");
                } finally {
                    updating.set(false);
                }
            });
        } catch (Exception error) {
            if (file != null) file.delete();
            updating.set(false);
            call.reject("The QuickPOS update could not be downloaded or verified. Try again.");
        }
    }

    private void download(String version, String expectedHash, File output) throws Exception {
        HttpURLConnection connection = (HttpURLConnection) new URL(RELEASES_URL + version + "/QuickPOS-" + version + ".apk").openConnection();
        connection.setInstanceFollowRedirects(false);
        connection.setConnectTimeout(12000);
        connection.setReadTimeout(30000);
        try {
            if (connection.getResponseCode() != HttpURLConnection.HTTP_OK) throw new IOException("Installer unavailable");
            MessageDigest digest = MessageDigest.getInstance("SHA-256");
            try (InputStream input = connection.getInputStream(); FileOutputStream stream = new FileOutputStream(output)) {
                byte[] buffer = new byte[64 * 1024];
                int count;
                while ((count = input.read(buffer)) != -1) {
                    digest.update(buffer, 0, count);
                    stream.write(buffer, 0, count);
                }
            }
            byte[] expected = new byte[32];
            for (int index = 0; index < expected.length; index++) {
                expected[index] = (byte) Integer.parseInt(expectedHash.substring(index * 2, index * 2 + 2), 16);
            }
            if (!MessageDigest.isEqual(digest.digest(), expected)) throw new IOException("Checksum mismatch");
        } finally {
            connection.disconnect();
        }
    }

    @SuppressWarnings("deprecation")
    private void validatePackage(Context context, File file, String version) throws Exception {
        PackageManager packages = context.getPackageManager();
        int flags = Build.VERSION.SDK_INT >= 28 ? PackageManager.GET_SIGNING_CERTIFICATES : PackageManager.GET_SIGNATURES;
        PackageInfo installed = packages.getPackageInfo(context.getPackageName(), flags);
        PackageInfo incoming = packages.getPackageArchiveInfo(file.getAbsolutePath(), flags);
        if (incoming == null || !installed.packageName.equals(incoming.packageName) || !version.equals(incoming.versionName)) {
            throw new IOException("Unexpected QuickPOS package");
        }
        long currentVersion = Build.VERSION.SDK_INT >= 28 ? installed.getLongVersionCode() : installed.versionCode;
        long incomingVersion = Build.VERSION.SDK_INT >= 28 ? incoming.getLongVersionCode() : incoming.versionCode;
        if (incomingVersion <= currentVersion || !sameSigners(installed, incoming)) throw new IOException("Update package is not trusted");
    }

    @SuppressWarnings("deprecation")
    private boolean sameSigners(PackageInfo installed, PackageInfo incoming) {
        Signature[] current = Build.VERSION.SDK_INT >= 28 && installed.signingInfo != null ? installed.signingInfo.getApkContentsSigners() : installed.signatures;
        Signature[] next = Build.VERSION.SDK_INT >= 28 && incoming.signingInfo != null ? incoming.signingInfo.getApkContentsSigners() : incoming.signatures;
        return current != null && next != null && current.length > 0 &&
            new HashSet<>(Arrays.asList(current)).equals(new HashSet<>(Arrays.asList(next)));
    }
}

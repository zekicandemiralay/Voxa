package com.quarc.voxa;

import android.app.DownloadManager;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.database.Cursor;
import android.net.Uri;
import android.os.Build;
import android.os.Environment;

import androidx.core.content.FileProvider;

import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import java.io.File;
import java.util.Locale;

/** Downloads a new APK from this app's own GitHub releases and opens the installer. JS name: Updater. */
@CapacitorPlugin(name = "Updater")
public class UpdaterPlugin extends Plugin {

    private static final String APK = "voxa-update.apk";
    // Nothing else is ever downloaded and handed to the installer, whatever the web side asks for.
    private static final String RELEASES = "https://github.com/zekicandemiralay/voxa/releases/download/";

    @PluginMethod
    public void downloadUpdate(PluginCall call) {
        String url = call.getString("url");
        String version = call.getString("version", "update");
        if (url == null || !url.toLowerCase(Locale.ROOT).startsWith(RELEASES) || url.contains("..")) {
            call.reject("not a Voxa release");
            return;
        }

        Context ctx = getContext();
        File dest = new File(ctx.getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS), APK);
        if (dest.exists()) dest.delete();

        DownloadManager.Request req = new DownloadManager.Request(Uri.parse(url));
        req.setTitle("Voxa " + version);
        req.setNotificationVisibility(DownloadManager.Request.VISIBILITY_VISIBLE_NOTIFY_COMPLETED);
        req.setDestinationInExternalFilesDir(ctx, Environment.DIRECTORY_DOWNLOADS, APK);
        req.setMimeType("application/vnd.android.package-archive");
        req.setAllowedOverMetered(true);
        req.setAllowedOverRoaming(true);

        DownloadManager dm = (DownloadManager) ctx.getSystemService(Context.DOWNLOAD_SERVICE);
        long downloadId = dm.enqueue(req);

        BroadcastReceiver onComplete = new BroadcastReceiver() {
            @Override
            public void onReceive(Context context, Intent intent) {
                if (intent.getLongExtra(DownloadManager.EXTRA_DOWNLOAD_ID, -1) != downloadId) return;
                // The broadcast also arrives for a failed download (and anyone could send one): ask.
                if (succeeded(dm, downloadId)) installApk(context);
                try {
                    context.unregisterReceiver(this);
                } catch (Exception ignored) {
                    // already gone
                }
            }
        };

        IntentFilter filter = new IntentFilter(DownloadManager.ACTION_DOWNLOAD_COMPLETE);
        // Exported: the system's download service, which sends this, is a different app.
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            ctx.registerReceiver(onComplete, filter, Context.RECEIVER_EXPORTED);
        } else {
            ctx.registerReceiver(onComplete, filter);
        }

        call.resolve();
    }

    private static boolean succeeded(DownloadManager dm, long id) {
        try (Cursor c = dm.query(new DownloadManager.Query().setFilterById(id))) {
            if (c == null || !c.moveToFirst()) return false;
            int column = c.getColumnIndex(DownloadManager.COLUMN_STATUS);
            return column >= 0 && c.getInt(column) == DownloadManager.STATUS_SUCCESSFUL;
        }
    }

    private void installApk(Context context) {
        File file = new File(context.getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS), APK);
        if (!file.exists()) return;
        Uri uri = FileProvider.getUriForFile(context, context.getPackageName() + ".fileprovider", file);
        Intent intent = new Intent(Intent.ACTION_VIEW);
        intent.setFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_GRANT_READ_URI_PERMISSION);
        intent.setDataAndType(uri, "application/vnd.android.package-archive");
        context.startActivity(intent);
    }
}

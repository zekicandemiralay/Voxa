package com.quarc.voxa;

import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.ContentResolver;
import android.content.Intent;
import android.database.Cursor;
import android.net.Uri;
import android.provider.DocumentsContract;
import android.provider.DocumentsContract.Document;

import androidx.activity.result.ActivityResult;

import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;

import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.util.ArrayList;
import java.util.List;
import java.util.UUID;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * Choosing a whole folder. JS name: FolderPicker.
 *
 * The web view has no folder picker, and a CT is hundreds of files. pick() opens the system's folder
 * chooser, copies everything below the chosen folder into the app's cache and resolves to
 * { files: [{ path, name: "Folder/sub/file" }] } (an empty list when the chooser was closed). The web
 * side reads the copies and then calls clear(). "reading" is announced once a folder was chosen.
 */
@CapacitorPlugin(name = "FolderPicker")
public class FolderPickerPlugin extends Plugin {

    private static final String DIR = "folder";
    private static final int MAX_FILES = 20000;
    private static final int MAX_DEPTH = 12;

    private final ExecutorService executor = Executors.newSingleThreadExecutor();

    private File dir() {
        return new File(getContext().getCacheDir(), DIR);
    }

    @Override
    public void load() {
        // Left over from an app that was closed half way: patient data, so gone.
        executor.execute(() -> MainActivity.wipe(dir()));
    }

    @PluginMethod
    public void pick(PluginCall call) {
        try {
            startActivityForResult(call, new Intent(Intent.ACTION_OPEN_DOCUMENT_TREE), "picked");
        } catch (ActivityNotFoundException e) {
            call.reject("no folder chooser on this device");
        }
    }

    @PluginMethod
    public void clear(PluginCall call) {
        executor.execute(() -> {
            MainActivity.wipe(dir());
            call.resolve();
        });
    }

    @ActivityCallback
    private void picked(PluginCall call, ActivityResult result) {
        if (call == null) return;
        Intent data = result.getData();
        if (result.getResultCode() != Activity.RESULT_OK || data == null || data.getData() == null) {
            call.resolve(listing(new JSArray()));
            return;
        }
        Uri tree = data.getData();
        notifyListeners("reading", new JSObject());
        executor.execute(() -> {
            try {
                File target = dir();
                MainActivity.wipe(target);
                if (!target.mkdirs()) throw new IOException("no cache folder");
                JSArray files = new JSArray();
                String rootId = DocumentsContract.getTreeDocumentId(tree);
                walk(tree, rootId, nameOf(tree, rootId), 0, target, files);
                call.resolve(listing(files));
            } catch (Exception e) {
                // Half a series would look like a whole one: all or nothing.
                MainActivity.wipe(dir());
                call.reject("could not read the folder", e);
            }
        });
    }

    private static JSObject listing(JSArray files) {
        JSObject result = new JSObject();
        result.put("files", files);
        return result;
    }

    private static final class Entry {
        final String id;
        final String name;
        final boolean folder;

        Entry(String id, String name, boolean folder) {
            this.id = id;
            this.name = name;
            this.folder = folder;
        }
    }

    private void walk(Uri tree, String documentId, String prefix, int depth, File target, JSArray out) throws IOException {
        ContentResolver resolver = getContext().getContentResolver();
        Uri children = DocumentsContract.buildChildDocumentsUriUsingTree(tree, documentId);
        String[] columns = { Document.COLUMN_DOCUMENT_ID, Document.COLUMN_DISPLAY_NAME, Document.COLUMN_MIME_TYPE, Document.COLUMN_FLAGS };
        List<Entry> entries = new ArrayList<>();
        try (Cursor c = resolver.query(children, columns, null, null, null)) {
            if (c == null) throw new IOException("unreadable folder");
            while (c.moveToNext()) {
                String name = c.getString(1);
                if (name == null || name.startsWith(".")) continue;
                // A "virtual" document (an online-only office file) has no bytes to copy.
                if ((c.getInt(3) & Document.FLAG_VIRTUAL_DOCUMENT) != 0) continue;
                entries.add(new Entry(c.getString(0), name.replace('/', '_'), Document.MIME_TYPE_DIR.equals(c.getString(2))));
            }
        }
        for (Entry entry : entries) {
            String path = prefix + "/" + entry.name;
            if (entry.folder) {
                if (depth < MAX_DEPTH) walk(tree, entry.id, path, depth + 1, target, out);
                continue;
            }
            if (out.length() >= MAX_FILES) throw new IOException("too many files");
            File copy = new File(target, UUID.randomUUID().toString());
            try (InputStream in = resolver.openInputStream(DocumentsContract.buildDocumentUriUsingTree(tree, entry.id));
                 OutputStream os = new FileOutputStream(copy)) {
                if (in == null) throw new IOException("unreadable file");
                byte[] buffer = new byte[64 * 1024];
                int n;
                while ((n = in.read(buffer)) != -1) os.write(buffer, 0, n);
            }
            JSObject file = new JSObject();
            file.put("path", copy.getAbsolutePath());
            file.put("name", path);
            out.put(file);
        }
    }

    private String nameOf(Uri tree, String documentId) {
        Uri document = DocumentsContract.buildDocumentUriUsingTree(tree, documentId);
        try (Cursor c = getContext().getContentResolver().query(document, new String[] { Document.COLUMN_DISPLAY_NAME }, null, null, null)) {
            if (c != null && c.moveToFirst() && c.getString(0) != null) return c.getString(0).replace('/', '_');
        } catch (Exception ignored) {
            // a plain name will do
        }
        return "folder";
    }
}

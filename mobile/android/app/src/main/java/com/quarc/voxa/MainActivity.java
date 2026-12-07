package com.quarc.voxa;

import android.os.Bundle;
import com.getcapacitor.BridgeActivity;

import java.io.File;

public class MainActivity extends BridgeActivity {
    @Override
    public void onCreate(Bundle savedInstanceState) {
        registerPlugin(UpdaterPlugin.class);
        // "Open with" and the share sheet: files handed to the app by other apps.
        registerPlugin(OpenWithPlugin.class);
        // Choosing a whole folder (a CT is hundreds of files).
        registerPlugin(FolderPickerPlugin.class);
        // Quarc Store single sign-on (see Quarc_Store/sso-kit/README.md).
        registerPlugin(QuarcSsoPlugin.class);
        super.onCreate(savedInstanceState);
        // Copies made for the share sheet do not stay around.
        if (savedInstanceState == null) wipe(new File(getCacheDir(), "export"));
    }

    static void wipe(File file) {
        File[] children = file.listFiles();
        if (children != null) {
            for (File child : children) wipe(child);
        }
        file.delete();
    }
}

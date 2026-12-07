package com.fileqr.transfer;

import android.os.Bundle;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    @Override
    public void onCreate(Bundle savedInstanceState) {
        registerPlugin(ScreenQrPlugin.class);
        super.onCreate(savedInstanceState);
    }
}
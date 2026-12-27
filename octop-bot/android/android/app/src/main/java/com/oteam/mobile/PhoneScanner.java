package com.oteam.mobile;

import androidx.activity.result.ActivityResult;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.journeyapps.barcodescanner.ScanOptions;
import com.journeyapps.barcodescanner.ScanIntentResult;

@CapacitorPlugin(name = "PhoneScanner")
public class PhoneScanner extends Plugin {
    @PluginMethod public void scan(PluginCall call) {
        ScanOptions options = new ScanOptions().setDesiredBarcodeFormats(ScanOptions.QR_CODE)
            .setPrompt("扫描电脑「手机互联」中的配对二维码")
            .setOrientationLocked(false).setBarcodeImageEnabled(false).setBeepEnabled(false);
        startActivityForResult(call, options.createScanIntent(getActivity()), "scanned");
    }

    @ActivityCallback private void scanned(PluginCall call, ActivityResult result) {
        if (call == null) return;
        ScanIntentResult scan = ScanIntentResult.parseActivityResult(result.getResultCode(), result.getData());
        JSObject reply = new JSObject();
        reply.put("text", scan.getContents());
        call.resolve(reply);
    }
}

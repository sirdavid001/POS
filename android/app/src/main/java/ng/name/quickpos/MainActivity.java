package ng.name.quickpos;

import android.os.Bundle;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    @Override
    public void onCreate(Bundle savedInstanceState) {
        registerPlugin(QuickPOSUpdaterPlugin.class);
        super.onCreate(savedInstanceState);
    }
}

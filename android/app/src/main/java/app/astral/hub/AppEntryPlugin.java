package app.astral.hub;

import android.content.Intent;
import android.net.Uri;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.util.UUID;

@CapacitorPlugin(name = "AstralEntry")
public class AppEntryPlugin extends Plugin {
    // Stamped on an intent once handed over, so a recreated activity does not deliver it twice.
    static final String CONSUMED = "app.astral.hub.entry.CONSUMED";
    static final int URL_LIMIT = 4096;
    // The composer's own limit, the same as in shared/app-entry.mjs.
    static final int TEXT_LIMIT = 8000;

    // Only the raw address crosses to the web layer, which validates every parameter.
    static String entryUrl(Intent intent) {
        if (intent == null || !"android.intent.action.VIEW".equals(intent.getAction())
                || intent.getBooleanExtra(CONSUMED, false)) return null;
        Uri data = intent.getData();
        if (data == null || !"astralhub".equalsIgnoreCase(data.getScheme())) return null;
        String value = data.toString();
        return value.length() > URL_LIMIT ? null : value;
    }

    // A system share or a text-selection request. The web layer decides whether the text can be
    // used; this side only limits how much of it crosses the bridge.
    static JSObject draft(Intent intent) {
        if (intent == null || intent.getBooleanExtra(CONSUMED, false)) return null;
        boolean share = Intent.ACTION_SEND.equals(intent.getAction());
        if (!share && !"android.intent.action.PROCESS_TEXT".equals(intent.getAction())) return null;
        JSObject draft = new JSObject();
        draft.put("source", share ? "share" : "selection");
        String type = intent.getType();
        if (share && type != null && !"text/plain".equalsIgnoreCase(type)) {
            draft.put("unsupported", true);
            return draft;
        }
        CharSequence text = intent.getCharSequenceExtra(share ? Intent.EXTRA_TEXT : "android.intent.extra.PROCESS_TEXT");
        if (text == null) {
            // A shared file or image carries an address instead of text.
            if (share && (intent.hasExtra(Intent.EXTRA_STREAM) || intent.getClipData() != null))
                draft.put("unsupported", true);
            return draft;
        }
        if (text.length() > TEXT_LIMIT) {
            // Never cut inside a character pair.
            boolean pair = Character.isHighSurrogate(text.charAt(TEXT_LIMIT - 1));
            text = text.subSequence(0, pair ? TEXT_LIMIT - 1 : TEXT_LIMIT);
            draft.put("overflow", true);
        }
        draft.put("text", text.toString());
        return draft;
    }

    static JSObject event(Intent intent) {
        String url = entryUrl(intent);
        if (url != null) {
            JSObject event = new JSObject();
            event.put("url", url);
            return event;
        }
        JSObject draft = draft(intent);
        if (draft == null) return null;
        JSObject event = new JSObject();
        event.put("draft", draft);
        return event;
    }

    @Override protected void handleOnNewIntent(Intent intent) {
        JSObject event = event(intent);
        if (event == null) return;
        intent.putExtra(CONSUMED, true);
        // Retained listener replays carry the same ID. Separate intents get
        // separate IDs even when their text is identical.
        event.put("deliveryId", UUID.randomUUID().toString());
        // On a cold start the web layer attaches its listener later; keep the entry until then.
        notifyListeners("appEntry", event, true);
    }
}

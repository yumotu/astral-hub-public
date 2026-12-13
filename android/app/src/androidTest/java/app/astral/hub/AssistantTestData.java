package app.astral.hub;

import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebView;
import com.getcapacitor.BridgeWebViewClient;
import java.io.ByteArrayInputStream;
import java.nio.charset.StandardCharsets;
import java.util.Map;

/** Render the real DPH chat with a synthetic, read-only catalogue. No host or model calls. */
final class AssistantTestData {
    static final String CHAT = "91575148-c822-4d66-8569-e24fffe185d3";
    private static final String CONNECTION = "4d4fc667-a8be-4d5b-8665-89e594c3062f";
    private static final String PROJECT = "9401b201-3ec9-45c1-9b8a-09aea1953900";
    private static final String DEVICE = "3530b40f-7ad7-4022-b610-bc214e42cc50";
    private static final String ROOT = "/api/agent/remote";
    private static final String CONVERSATION = """
        {"id":"%s","sessionId":"%s","connectionId":"%s","projectId":"%s","title":"合成对话",
         "updatedAt":"2026-12-13T02:00:00Z","state":"ready","status":"done","connection":"connected",
         "messages":[],"actions":[],"tools":[],"interactions":[],"uiRequests":[],"queue":[],
         "appTools":{"available":true,"enabled":true,"tasks":[]},
         "hasMore":false,"stopPending":false,"runState":{"state":"complete","busy":false,"label":"已完成"}}
        """.formatted(CHAT, CHAT, CONNECTION, PROJECT);

    static String catalogue(String origin, String id, String device, String project) {
        boolean remote = "remote".equals(origin);
        String segment = """
            {"origin":"%s","nativeId":"%s","runtime":{"backend":"%s","location":"computer",
             "transport":"%s","deviceId":"%s","projectId":"%s","connectionId":%s,"sessionKey":"%s"}}
            """.formatted(origin, id, remote ? "dsh" : "pi", remote ? "dsh-remote" : "relay",
                        device, project, remote ? "\"" + CONNECTION + "\"" : "null", id);
        return """
            {"preferences":{"defaultBackend":"dsh"},"conversations":[{
              "id":"623eb291-bd93-42ad-95c8-61378703cc21","title":"合成对话",
              "active":%s,"segments":[%s],"updatedAt":"2026-12-13T02:00:00Z",
              "runState":{"state":"complete","busy":false,"label":"已完成"}}]}
            """.formatted(segment, segment);
    }

    static String get(String path) {
        if (path.equals("/api/notifications")) return "{\"notifications\":[],\"unread\":0,\"cursor\":0}";
        if (path.equals("/api/assistant/conversations")) return catalogue("remote", CHAT, DEVICE, PROJECT);
        if (path.equals("/api/assistant/project-management")) return "{\"projects\":[],\"computers\":[]}";
        if (path.equals("/api/assistant/targets")) return """
            {"targets":[{"origin":"remote","connectionId":"%s","projectId":"%s","projectName":"项目",
              "location":"computer","locationName":"合成工作站","hostId":"%s"}]}
            """.formatted(CONNECTION, PROJECT, DEVICE);
        if (path.equals(ROOT + "/connections")) return """
            {"connections":[{"id":"%s","state":"ready","name":"合成工作站",
             "host":{"deviceId":"%s","name":"合成工作站","location":"computer"}}]}
            """.formatted(CONNECTION, DEVICE);
        if (path.equals(ROOT + "/connections/" + CONNECTION + "/catalogue")) return """
            {"host":{"deviceId":"%s","name":"合成工作站","location":"computer"},
             "workspaces":[{"id":"%s","name":"项目"}],"sessions":[]}
            """.formatted(DEVICE, PROJECT);
        if (path.equals(ROOT + "/conversations")) return "{\"conversations\":[" + CONVERSATION + "]}";
        String chat = ROOT + "/conversations/" + CHAT;
        if (path.equals(chat)) return "{\"conversation\":" + CONVERSATION + "}";
        if (path.equals(chat + "/extensions/requests")) return "{\"pending\":[],\"operations\":[]}";
        if (path.equals(chat + "/controls")) return """
            {"controls":{"permissions":{"currentValue":"read-only"},
              "permissionOptions":[{"value":"read-only","name":"只读"}],
              "skills":[{"name":"sample","description":"合成技能","modelInvocable":true}],
              "model":null,"models":null,"terminal":null}}
            """;
        return null;
    }

    static void reload(MainActivity activity) {
        WebView view = activity.getBridge().getWebView();
        view.setWebViewClient(new BridgeWebViewClient(activity.getBridge()) {
            @Override public WebResourceResponse shouldInterceptRequest(WebView web, WebResourceRequest request) {
                String path = request.getUrl().getPath();
                if (path == null || !path.startsWith("/api/")) return super.shouldInterceptRequest(web, request);
                String data = "GET".equals(request.getMethod()) ? AssistantTestData.get(path) : null;
                byte[] body = (data == null ? "{\"error\":\"Not in assistant fixture\"}" : data)
                    .getBytes(StandardCharsets.UTF_8);
                return new WebResourceResponse("application/json", "UTF-8", data == null ? 404 : 200,
                    data == null ? "Not Found" : "OK", Map.of("Cache-Control", "no-store"),
                    new ByteArrayInputStream(body));
            }
        });
        view.reload();
    }
}

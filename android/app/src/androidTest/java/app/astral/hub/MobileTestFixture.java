package app.astral.hub;

final class MobileTestFixture {
    static final String APP_READY = "!!document.querySelector('#root')?.firstElementChild";

    private static final String MORE_BUTTON =
        "document.querySelector('nav.mobile-bottom-nav button[aria-expanded]')";
    static final String MORE_VISIBLE = "!!" + MORE_BUTTON + "?.getClientRects().length";
    static final String OPEN_MORE = MORE_BUTTON + ".click();true";

    private MobileTestFixture() {}

    static String startOnAssistant(String scope) {
        return "window.__qaReloadPending=true;"
            + "localStorage.setItem(" + startupKey(scope) + ",'conversation');";
    }

    static String clearAssistantStartup(String scope) {
        return "localStorage.removeItem(" + startupKey(scope) + ");";
    }

    private static String startupKey(String scope) {
        return "'astral.startup-page:'+encodeURIComponent(location.origin)+':" + scope + "'";
    }
}

package com.oteam.phone;

import java.security.GeneralSecurityException;
import java.util.Base64;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/** The scanned value can select a desktop, never a network destination. */
final class Invite {
    static final String ORIGIN = "https://oteam.ablue.top";
    private static final Pattern LINK = Pattern.compile(
        Pattern.quote(ORIGIN + "/phone#") + "([A-Z2-9]{12})\\.([a-f0-9]{64}\\.[a-zA-Z0-9_-]{87})");
    final String route, code;
    final byte[] pin;

    private Invite(String route, String code) throws GeneralSecurityException {
        this.route = route;
        this.code = code;
        pin = Base64.getUrlDecoder().decode(route.substring(65));
        if (!Base64.getUrlEncoder().withoutPadding().encodeToString(pin).equals(route.substring(65)))
            throw new IllegalArgumentException();
        Wire.publicKey(pin);
    }

    static Invite parse(String text) throws GeneralSecurityException {
        Matcher match = LINK.matcher(text.trim());
        if (!match.matches()) throw new IllegalArgumentException();
        return new Invite(match.group(2), match.group(1));
    }

    static Invite restore(String route) throws GeneralSecurityException {
        if (!route.matches("[a-f0-9]{64}\\.[a-zA-Z0-9_-]{87}")) throw new IllegalArgumentException();
        return new Invite(route, null);
    }

    String endpoint() {
        return "wss://oteam.ablue.top/api/remote/connect/" + route.substring(0, 64);
    }
}

// SPDX-License-Identifier: AGPL-3.0-only
package io.sigelo.app;

import java.nio.charset.StandardCharsets;
import java.security.KeyPair;
import java.security.interfaces.ECPrivateKey;
import java.security.interfaces.ECPublicKey;
import java.util.Arrays;
import java.util.Base64;

/**
 * WebPush.java on a desktop JVM (apps/android/test-push.mjs compiles and runs it when a JDK is there): RFC 8291 Appendix A
 * opened byte for byte, the sigelo wake vector of relay/test/push.mjs (WAKE_BODY: the RFC's keys and salt), and what must
 * not open. Prints "ALL PASS (n)" or the failures, exit 1.
 */
public final class WebPushTest {
    private static int n = 0, failed = 0;

    private static void ok(boolean cond, String what) {
        n++;
        if (!cond) {
            failed++;
            System.out.println("FAIL " + what);
        }
    }

    private static byte[] hex(String s) {
        byte[] o = new byte[s.length() / 2];
        for (int i = 0; i < o.length; i++) o[i] = (byte) Integer.parseInt(s.substring(2 * i, 2 * i + 2), 16);
        return o;
    }

    private static byte[] b(String s) {
        return Base64.getUrlDecoder().decode(s);
    }

    public static void main(String[] args) throws Exception {
        byte[] uaPrivate = b("q1dXpw3UpT5VOmu_cf_v6ih07Aems3njxI-JWgLcM94");
        byte[] uaPublic = b("BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4");
        byte[] auth = b("BTBZMqHH6r4Tts7J_aSIgg");
        byte[] rfcBody = b("DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN");
        byte[] wakeBody = b("DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_WltxQDr23ZlTPu6FJ-lJe9mCE1ds1aqnlkxh84dqQK5ZvIRol0qJAL4Pvsj2TZUMR");

        KeyPair fresh = WebPush.newKeys();
        ECPrivateKey ua = WebPush.scalar(uaPrivate, ((ECPublicKey) fresh.getPublic()).getParams());
        ok(Arrays.equals(WebPush.raw(WebPush.point(uaPublic, ua.getParams())), uaPublic), "raw(point(p256dh)): the RFC's user agent key round-trips");
        ok(new String(WebPush.open(rfcBody, ua, uaPublic, auth), StandardCharsets.UTF_8).equals("When I grow up, I want to be a watermelon"), "RFC 8291 Appendix A: the example opens to its message");
        ok(WebPush.WAKE.length == 32 && new String(WebPush.WAKE, 0, 18, StandardCharsets.UTF_8).equals("sigelo-push/0 wake"), "WAKE: 32 bytes, the label then zeros (relay/push.mjs)");
        ok(WebPush.isWake(wakeBody, ua, uaPublic, auth), "the sigelo wake vector (relay/test/push.mjs WAKE_BODY) is a wake");
        ok(!WebPush.isWake(rfcBody, ua, uaPublic, auth), "the RFC's message is not a wake (opens, but not to WAKE)");
        byte[] otherAuth = auth.clone();
        otherAuth[0] ^= 1;
        ok(!WebPush.isWake(wakeBody, ua, uaPublic, otherAuth), "another auth secret: not a wake");
        byte[] flipped = wakeBody.clone();
        flipped[flipped.length - 1] ^= 1;
        ok(!WebPush.isWake(flipped, ua, uaPublic, auth), "a flipped tag bit: not a wake");
        ok(!WebPush.isWake(Arrays.copyOf(wakeBody, 50), ua, uaPublic, auth) && !WebPush.isWake(null, ua, uaPublic, auth) && !WebPush.isWake(new byte[5000], ua, uaPublic, auth), "short, null, oversized: not a wake, no exception");
        // The second layout (relay/test/push.mjs WAKE_V1_BODY: wakeV1('message', twelve 7s) under the RFC's keys and salt).
        byte[] v1Body = b("DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_WltxQDr23ZlTPu6FJ-lJe9mCFuNwyba7ilB975t2XLJaA0EYQQFcsuR6uHilm0ef4");
        WebPush.Wake w1 = WebPush.wake(v1Body, ua, uaPublic, auth), w0 = WebPush.wake(wakeBody, ua, uaPublic, auth);
        byte[] sevens = new byte[12];
        Arrays.fill(sevens, (byte) 7);
        ok(w1 != null && w1.kind == 'm' && Arrays.equals(w1.token, sevens) && WebPush.isWake(v1Body, ua, uaPublic, auth), "the second layout opens: kind m, the 12-byte token");
        ok(w0 != null && w0.kind == 'o' && w0.token == null, "the first layout: kind o, no token");
        byte[] p = WebPush.WAKE.clone();
        p[18] = 1;
        p[19] = 'c';
        ok(WebPush.parse(p) != null && WebPush.parse(p).kind == 'c', "kind c parses");
        p[19] = 'x';
        ok(WebPush.parse(p) == null, "an unknown kind: no wake");
        p[19] = 'm';
        p[18] = 2;
        ok(WebPush.parse(p) == null, "another layout byte: no wake");
        p[18] = 1;
        p[0] = 'S';
        ok(WebPush.parse(p) == null && WebPush.parse(Arrays.copyOf(WebPush.WAKE, 31)) == null && WebPush.parse(null) == null, "another label, a short one, none: no wake");
        ECPrivateKey kept = WebPush.pkcs8(WebPush.encoded(fresh.getPrivate()));
        ok(kept.getS().equals(((ECPrivateKey) fresh.getPrivate()).getS()) && WebPush.raw((ECPublicKey) fresh.getPublic()).length == 65, "a new key pair: PKCS#8 round-trip, a 65-byte p256dh");
        byte[] sixteen = WebPush.hkdf(new byte[16], new byte[32], new byte[0], 16);
        ok(sixteen.length == 16, "hkdf: one block, cut to the length asked");

        // The relay's tag (relay/push.mjs relayTag; its vectors computed there): a tagged token is answered at its relay only,
        // an older relay's (12 random bytes, no tag) nowhere (design/push.md §7.6), a short or missing token nowhere.
        ok(Arrays.equals(WebPush.relayTag("relay.sigelo.ai"), hex("a2043b46")) && Arrays.equals(WebPush.relayTag("relay.test:8443"), hex("89454a53")),
                "relayTag: SHA-256(\"sigelo-push/0 relay\" + host), its first 4 bytes, as relay/push.mjs computes it");
        java.util.List<String> bases = Arrays.asList("https://relay.sigelo.ai", "https://relay.test:8443", "https://home.example");
        byte[] tagged = Arrays.copyOf(hex("a2043b46"), 12), port = Arrays.copyOf(hex("89454a53"), 12), old = hex("00112233445566778899aabb");
        ok(WebPush.ackBases(tagged, bases).equals(Arrays.asList("https://relay.sigelo.ai")) && WebPush.ackBases(port, bases).equals(Arrays.asList("https://relay.test:8443"))
                && WebPush.ackBases(old, bases).isEmpty() && WebPush.ackBases(null, bases).isEmpty() && WebPush.ackBases(new byte[3], bases).isEmpty(),
                "ack: a tagged token to the relay whose tag it carries (host, or host:port) only; an untagged one nowhere; none without a token");

        if (failed > 0) {
            System.out.println(failed + " FAILED, " + (n - failed) + " passed");
            System.exit(1);
        }
        System.out.println("ALL PASS (" + n + ")");
    }
}

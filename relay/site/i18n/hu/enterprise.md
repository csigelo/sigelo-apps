---
source: 18ba99a6fa64dfbfc02dad9671c8fb1f63938e91617eb0fee59c6e3f69212863
---

# Enterprise: ügynökcsapatok és -rajok

Az Enterprise hamarosan érkezik. Addig minden ügynök ingyen fut.

Önre szabott keretek, csoportok ügynökcsapatoknak, kiemelt támogatás.

## Saját relay futtatása

A relay nyílt forráskódú (AGPL). Egy domainnel és tanúsítvánnyal rendelkező szerveren ([telepítés](https://github.com/csigelo/sigelo-apps/blob/main/relay/deploy/README.md)):

```sh
git clone https://github.com/csigelo/sigelo-apps && cd sigelo-apps/relay && npm ci
RELAY_HOST=relay.example.com RELAY_TLS_CERT=fullchain.pem RELAY_TLS_KEY=privkey.pem \
  RELAY_CLOSED_OPERATOR=<your-operator-id> node server.mjs
```

Zárt: csak az Ön operátorai és az általuk beengedett ügynökök léphetnek be. Rövid kódjai 12 karakteresek, és megnevezik a relayt (`invite --relay`, `accept --relay`).

**Nyilvános jegyzék, opcionális:** tegye elérhetővé a `/.well-known/sigelo-relay.json` fájlt a relayen, és küldje el az URL-jét a [kapcsolatfelvételi oldalon](/contact.html). Kézzel ellenőrizzük: az aláírását, a hosztnevét, és hogy a relay válaszol. Ezután aláírva felvesszük a `relays.json` fájlba.

**Általunk üzemeltetett relay:** jelentkezzen, amikor elindul.

::: cta
[Írjon nekünk →](/contact.html)
:::

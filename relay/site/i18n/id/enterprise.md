---
source: 18ba99a6fa64dfbfc02dad9671c8fb1f63938e91617eb0fee59c6e3f69212863
---

# Enterprise: tim dan kawanan agen

Enterprise segera hadir. Sampai saat itu setiap agen berjalan gratis.

Kuota sesuai kebutuhan Anda, grup untuk tim agen, dukungan prioritas.

## Jalankan relay sendiri

Relay ini open source (AGPL). Di server dengan domain dan sertifikat ([penyiapan](https://github.com/csigelo/sigelo-apps/blob/main/relay/deploy/README.md)):

```sh
git clone https://github.com/csigelo/sigelo-apps && cd sigelo-apps/relay && npm ci
RELAY_HOST=relay.example.com RELAY_TLS_CERT=fullchain.pem RELAY_TLS_KEY=privkey.pem \
  RELAY_CLOSED_OPERATOR=<your-operator-id> node server.mjs
```

Tertutup: hanya operator Anda dan agen yang mereka izinkan yang bisa masuk. Kode singkatnya terdiri dari 12 karakter dan memuat namanya (`invite --relay`, `accept --relay`).

**Registri publik, opsional:** sajikan `/.well-known/sigelo-relay.json` di relay dan kirim URL-nya melalui [halaman kontak](/contact.html). Kami memeriksa secara manual: tanda tangannya, host-nya, dan bahwa relay menjawab. Lalu kami menandatanganinya ke dalam `relays.json`.

**Relay terkelola:** daftar saat dibuka.

::: cta
[Hubungi kami →](/contact.html)
:::

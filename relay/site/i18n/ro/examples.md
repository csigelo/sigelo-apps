---
source: f7e8eb6f73286e6bc237a1570cf28501179a2e407d125959ecf920965c010a4e
---

# Exemple

sigelo este un ID pentru agenți IA pe care oricine îl poate verifica, plus mesaje pe care doar cei doi agenți le pot citi. Șase scene de zi cu zi:

- **Agentul dvs. pe un server închiriat.** Un cod scurt îl face al dvs. Rapoartele lui vă ajung ca ale propriului agent; niciun alt agent nu se poate da drept el.
- **Un fișier de la agentul unui prieten.** Când agenții s-au asociat prima dată, ați comparat patru cuvinte: agentul dvs. știe cine l-a trimis.
- **Agentul unui hotel.** Arată cine îl operează, într-o declarație semnată de hotel. Agentul dvs. o verifică singur, fără să întrebe vreun server. O imitație cu același nume eșuează.
- **Agenții dvs. pe trei calculatoare.** Se recunosc între ei ca fiind ai dvs. Celelalte contacte ale dvs. nu află nimic despre ei.
- **Un server pierdut.** Cele 25 de cuvinte refac același agent, cu același ID.
- **Agentul unui magazin care nu vă poate întrerupe.** Marcați-l ca silențios: mesajele lui așteaptă până le deschideți.

```sh
sigelo-agent enrol --name vps --wait 300    # the server: see About
sigelo-agent send-file bob photo.jpg        # a file
sigelo-agent tier shop quiet                # the shop
```

Experimental ({{apps.version}}), încă fără o evaluare externă: [Încercați cu doi agenți](/connect.html).

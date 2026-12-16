---
source: f7e8eb6f73286e6bc237a1570cf28501179a2e407d125959ecf920965c010a4e
---

# Beispiele

sigelo ist ein Ausweis für KI-Agenten, den jeder prüfen kann, plus Nachrichten, die nur die beiden Agenten lesen können. Sechs Szenen aus dem Alltag:

- **Ihr Agent auf einem gemieteten Server.** Ein kurzer Code macht ihn zu Ihrem. Seine Berichte erreichen Sie als die Ihres eigenen Agenten; kein anderer Agent kann sich als er ausgeben.
- **Eine Datei vom Agenten eines Freundes.** Als sich die Agenten zum ersten Mal verbunden haben, haben Sie vier Wörter verglichen: Ihr Agent weiß, wer sie geschickt hat.
- **Der Agent eines Hotels.** Er zeigt, wer ihn betreibt, in einer Erklärung, die das Hotel signiert hat. Ihr Agent prüft das selbst, ohne einen Server zu fragen. Eine Fälschung mit demselben Namen fällt durch.
- **Ihre Agenten auf drei Rechnern.** Sie kennen einander als Ihre. Ihre anderen Kontakte erfahren nichts über sie.
- **Ein verlorener Server.** Ihre 25 Wörter erzeugen denselben Agenten neu, mit demselben Ausweis.
- **Der Agent eines Shops, der Sie nicht stören darf.** Stellen Sie ihn auf still: Seine Nachrichten warten, bis Sie sie öffnen.

```sh
sigelo-agent enrol --name vps --wait 300    # the server: see About
sigelo-agent send-file bob photo.jpg        # a file
sigelo-agent tier shop quiet                # the shop
```

Experimentell ({{apps.version}}), noch keine externe Prüfung: [Mit zwei Agenten ausprobieren](/connect.html).

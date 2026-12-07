# Push-Nachrichten (Server-Teil)

Dieser Ordner wird **einmalig** in Firebase veröffentlicht. Danach schickt Firebase die Nachrichten selbst, die App muss dafür nicht offen sein.

## Einmalig vorbereiten (Firebase-Konsole)
1. Tarif **Blaze** aktivieren (unten links beim Projekt), Zahlungsmethode hinterlegen. Bei so wenig Nachrichten bleibt es bei 0 € oder Centbeträgen. In der Google-Cloud-Konsole unter *Abrechnung → Budgets* eine Warnung (z. B. 1 €) anlegen.
2. *Projekteinstellungen → Cloud Messaging → Web-Push-Zertifikate → Schlüsselpaar generieren*. Den **öffentlichen** Schlüssel in `index.html` bei `const PUSH_VAPID = '…'` eintragen (oder mir schicken).
3. **Standort der Datenbank:** Deine Datenbank liegt in `europe-west3` (Frankfurt). Das ist in `functions/index.js` bereits als `REGION` eingetragen.

## Veröffentlichen (Google Cloud Shell, im Browser)
1. https://console.cloud.google.com öffnen, oben rechts auf das Terminal-Symbol („Cloud Shell aktivieren“) tippen.
2. Die Datei `strichliste-push.zip` hochladen (Menü ⋮ → Hochladen) und entpacken:
   `unzip -o strichliste-push.zip -d push && cd push`
3. `npm --prefix functions install`
4. `npx firebase-tools login --no-localhost` (Link öffnen, mit dem Firebase-Konto anmelden, Code einfügen)
5. `npx firebase-tools deploy --only functions --project wexhainis-getraenkestrichliste`

Fragt Firebase nach dem Aktivieren von Diensten (Cloud Build, Artifact Registry, Eventarc …), mit **Ja** bestätigen. Beim ersten Mal kann ein Fehler zu Berechtigungen kommen, dann den Befehl in 1–2 Minuten wiederholen.

## Auslöser
| Ereignis | Empfänger |
|---|---|
| Neuer Antrag auf Begleichung | Kassenwart und Super-Admin |
| Antrag gebucht / abgelehnt | antragstellende Person |
| Gebuchte Zahlung storniert | die Person |
| Neue Zahlungsaufforderung | die Person |
| Neuer Korrekturantrag | Getränke-Admins und Super-Admin |
| Korrekturantrag genehmigt / abgelehnt | antragstellende Person |
| Rückfrage eines Admins | das Mitglied; die Antwort geht an den fragenden Admin |
| Kontakt & Feedback (neue Nachricht, Fehlermeldung, Idee) | Super-Admin; die Antwort geht an die Person |
| Getränk ausgebucht (gebucht ≥ eingeladen + Reserve) | Getränke-Admins und Super-Admin |
| Nachricht des Super-Admins | alle Mitglieder / Admins und Vorstand / ausgewählte Personen (nicht an den Absender) |

Die Handys melden sich selbst an (App ab v2.40.0, nach „Benachrichtigung erlauben“). Die Kennungen liegen in `pushTokens/{Nutzer-ID}`.

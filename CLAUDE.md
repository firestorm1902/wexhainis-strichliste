# Hinweise für Claude

## Firestore-Regeln – eine Datei für alle Apps

Strichliste, Stundentracker und WexSuperAdmin nutzen dasselbe Firebase-Projekt (`wexhainis-getraenkestrichliste`) und damit **eine einzige Regeldatei**. Wer veröffentlicht, ersetzt immer die ganze Datei.

- **Maßgeblich ist `firestore.rules` im Repo `firestorm1902/wexhainis-stundentracker`.** Sie enthält beide Apps. Kopien in anderen Repos sind nur Spiegel.
- **Vor jeder Regeländerung:** zuerst die aktuell in Firebase veröffentlichten Regeln übernehmen (Firebase-Konsole → Firestore → Regeln, Editorinhalt auslesen) und mit der Datei im Stundentracker-Repo abgleichen. Nie eine ältere lokale Kopie veröffentlichen.
- **Nur die eigenen Abschnitte ändern** (z. B. Strichliste: Buchungen, Tage, Lager …; Stundentracker: `stunden`, `std*`). Gemeinsame Teile (`users`, Rollen, `isActive`, `slActive`, `stdActive`, Sperren) nur mit Rücksicht auf alle Apps ändern.
- **Nach jeder Regeländerung `firestore.rules` (und ggf. `storage.rules`) identisch in alle drei Repos committen und pushen:** `wexhainis-stundentracker` (maßgeblich), `wexhainis-strichliste` und `wexhainis-admin` – immer alle drei in derselben Sitzung, keine Kopie darf abweichen. **Veröffentlicht wird automatisch:** Der Workflow `.github/workflows/deploy-rules.yml` im Repo `wexhainis-strichliste` vergleicht alle 15 Minuten `firestore.rules`/`storage.rules` aus `wexhainis-stundentracker` (main) mit Firebase und veröffentlicht bei Abweichung. Regeln deshalb **nie direkt in der Firebase-Konsole ändern** – das würde überschrieben.
- **Reihenfolge beim Pushen:** zuerst `wexhainis-stundentracker`, danach `wexhainis-strichliste`. Der Workflow startet beim Push auf die Strichliste, veröffentlicht aber die Datei aus dem Stundentracker-Repo; andersherum geht der alte Stand live. Danach im Log des Laufs prüfen, dass der angezeigte Unterschied die neue Änderung enthält („success“ allein reicht nicht). Erst dann die App pushen. Von Hand starten: `gh api -X POST repos/firestorm1902/wexhainis-strichliste/actions/workflows/deploy-rules.yml/dispatches -f ref=main`.

## Server-Funktionen veröffentlichen

Jeder Push auf main, der `functions/` oder `firebase.json` ändert, veröffentlicht die Funktionen automatisch (GitHub Actions, `.github/workflows/deploy-functions.yml`, Anmeldung per Workload Identity über das Dienstkonto `github-deploy@wexhainis-getraenkestrichliste.iam.gserviceaccount.com`, nur aus diesem Repo). Kein `firebase deploy` von Hand nötig; Status im Actions-Tab.
Veröffentlicht werden nur geänderte Funktionen (`tools/geaendert.js` vergleicht mit dem letzten erfolgreichen Lauf; von Hand gestartet: alle). Firestore-Auslöser immer aus `./still` holen, nicht aus `firebase-functions/v2/firestore`: Beim Einspielen eines Backups bleiben sie sonst nicht still.

## Gemeinsame Bausteine (WexCore)

Gemeinsamer Code aller Apps liegt **nur** im Ordner `core/` des Repos `wexhainis-stundentracker` (Beschreibung: `core/README.md`):
- `wex-core.css` – gemeinsames Design (schlafende Wespe, Haken, Mülleimer, Ladeleiste, Einhand-Knopf …), per `<link>` vor dem App-CSS.
- `wex-base.js` – Hilfsfunktionen (`fxMode`/`fxSet`/`FXL`/`RM`, `hap`, `checkPop`, `binDrop`, `collapseRow`, `lastRow`, `byeAnim`, `softReload`, `ZW`/`zwRun`, `confetti`, `planeFly`, `handMode`, `wexEgg`, Wischgesten auf Zeilen, Knopf-Rückmeldung), vor dem App-Modul geladen. Die App gibt dafür `toast` (und falls vorhanden `dndOn`, `viewSig`, `themeFlip`, `titleBreak`) über `window` frei.
- `wex-core.js` – Bewegung, App-Gefühl (`wexAF`), Strich-Icons, Menüwechsel, Login-Intro (`wexIntro`), Gesten; Einstellungen je App in `window.WEX_CORE`.

Diese Funktionen nicht wieder in die App kopieren oder neu deklarieren (doppelte `const`/`let` brechen die Seite). Änderungen im Kern abwärtskompatibel halten und in allen vier Apps testen.

## Versionen, Verlauf und neue Apps (gilt für jede Wex-App)

- Jede App hat eine sichtbare Versionsnummer (`APP_VERSION`) und einen Versionsverlauf (`CHANGELOG`, neueste Version oben). Bei jeder Änderung einen Eintrag ergänzen. Den Verlauf sieht nur der Super-Admin (Tippen auf die Versionsnummer).
- Jede neue App muss in der Admin-App (`wexhainis-admin`) unter „Versionen & Update erzwingen“ erscheinen. Dafür braucht es:
  - in der neuen App: `{app}seen/{uid}` mit `{ open: serverTimestamp, on, v: APP_VERSION }` schreiben und `config/{app}app.force` beobachten (bei Änderung neu laden);
  - in `firestore.rules`: eine Regel für `{app}seen`;
  - in der Admin-App: Einträge in `APPN`, `APPURL`, `APPS`, `S.seen`, `S.appCfg` und `S.liveVer`, ein Listener beim Laden und ein Zweig in `forceApp`.
- Die Admin-App wird bei jeder neuen App vollständig erweitert, nicht nur bei den Versionen: Übersicht (Kennzahlen/Berechnungen der App), Online & Versionen (Zähler und Spalte), Mitglieder (Freigabe, Filter, Sammelaktionen), Rechte (Rollen der App), Mitglied-Detail, Links & Hilfe (App-Link und Repo) und – falls die App eigene Daten hat – Protokoll/Backups. Firestore-Regeln so ergänzen, dass der Super-Admin die Daten lesen darf.
- Vorbild ist WexUmzug (`umzseen`, `config/umzapp`).
- Neue Version und Neuladen: immer `wexUpdate({ busy })` aus `wex-base.js` nutzen (gleiche Anzeige „Neue Version wird geladen …“ und gleiches Neuladen in allen Apps), keine eigene Update-Leiste. Der Service Worker braucht `skipWaiting` + `clients.claim`.

- Übungen gibt es in jeder App mit Mitgliedern (Aufruf über „?“). Bei jeder Änderung der Oberfläche `demo/guide.js` der App mit anpassen: markierte Knöpfe (`hl`), Erfolgsprüfung (`ok`), Texte und Beispieldaten (`seed`) müssen passen. Danach den Testlauf ausführen, jede Übung muss mit ENDE enden: Strichliste `wexhainis-strichliste/tools/uebungen-test`, alle anderen Apps `wexhainis-stundentracker/tools/uebungen-test`. Technik der anderen Apps: `wexhainis-stundentracker/core/demo/` (Beschreibung in `core/README.md`). Neue Firestore-Funktionen (`F.…`) auch in `core/demo/firebase-firestore.js` ergänzen. Neue Apps bekommen von Anfang an eine Mitglieder-Übung (Ausnahme: Admin-App).

- Neuzeichnen nach Aktionen: Haupt-Render-Funktionen laufen über `wexKeepUI(root, fn, ansicht)` aus WexBase (Aufgeklapptes bleibt offen, Scrollposition bleibt). Für Inhalt mit nur delegierten Klicks kann `wexPatch(el, html)` statt innerHTML genutzt werden (kein Flackern). Neue Apps und neue Ansichten genauso anbinden.

## Push-Liste in der Admin-App pflegen
Alle Push-Nachrichten der Wex-Apps stehen in WexSuperAdmin unter „Push-Liste“ (`PUSH_LIST` und `PUSH_STAND` in `wexhainis-admin/index.html`). Wird eine Push hinzugefügt, geändert (Titel, Anlass, Empfänger, Nachsenden) oder entfernt – egal in welcher App oder in `wexhainis-strichliste/functions/` –, im selben Zug die Liste anpassen, `PUSH_STAND` auf das heutige Datum setzen und die Admin-App wie üblich mit Version und Changelog veröffentlichen.

## PC-Ansicht
Ab 1100 px Breite setzt `core/wex-base.js` die Klasse `html.wexpc` (CSS in `core/wex-core.css`). Das Hauptmenü mit `data-wexnav` wird zur Seitenleiste links, der Inhalt mit `data-wexmain` wird breiter (`--wexW`). Neue Ansichten und Apps sollen am PC brauchbar sein: Menü und Inhalt markieren und breite Inhalte (Tabellen, Planungen) mit `html.wexpc` gezielt nutzen. Stundentracker: Einsatzplanung als Planungsbrett mit Ziehen und Ablegen (`einsBoard`).

## Mülleimer beim Löschen (Pflicht in jeder Wex-App)
- Jede Lösch- bzw. Entfernen-Aktion zeigt den Mülleimer: Das Gelöschte (Zeile, Karte, Chip, Nachricht) fliegt hinein. Gilt auch für Löschen ohne Rückfrage, aus Dialogen/Sheets heraus und für „weiches“ Löschen (Feld setzen statt Dokument löschen).
- Umsetzung mit WexBase: `collapseRow(el)` (Zeile verschwindet), `binFly(el)` (Element bleibt stehen, z. B. „Nachricht gelöscht“) oder `binDrop(el)`. In der Rückfrage (`ask`) die richtige Zeile übergeben bzw. vorher setzen (`lastRow`, im Chat `binAt(el)`).
- Sicherheitsnetz im Kern (`wexBinAuto`, über `wexHook`): nach einem Lösch-Knopf und `deleteDoc`/`writeBatch().delete` kommt der Mülleimer automatisch, wenn die App keinen gezeigt hat. Das ersetzt nicht den eigenen Aufruf – vor allem nicht bei Löschen per `updateDoc`/`setDoc`.
- Neue Lösch-Funktionen immer im Browser prüfen: Mülleimer sichtbar?

## Datenschutz und gemeinsame Einstellungen (Pflicht in jeder Wex-App, auch in neuen)
- **Ein Datenschutzhinweis für alle Apps:** Text und Fenster stehen im Kern (`wexPriv`, `wexPrivacy` in `core/wex-base.js`), nie in einer App. Gezeigt werden nur die Apps, für die die Person freigeschaltet ist; jede wird einmal bestätigt (`users/{uid}.dsapps.{Kürzel}`).
- **Speichert eine App etwas Neues** (Sammlung, Feld, Standort, Dienst von außen) oder sehen es andere Personen als bisher: im selben Zug den Abschnitt der App in `wexPriv.APPS` anpassen. Bei wichtigen Änderungen den Super-Admin auf „Neue Fassung“ hinweisen. Nur schreiben, was die App wirklich tut. Neue Sammlungen mit eigenen Daten auch in `dl()` (Meine Daten herunterladen) aufnehmen.
- **Neue App:** Abschnitt in `wexPriv.APPS` anlegen, `wexPrivacy({ app, F, db, user, me, isSuper })` einbinden, `sync()` nach dem Laden von Profil und Rechten aufrufen, Fußzeile mit `data-wexpriv`-Knopf (Vorbild: WexUmzug).
- **Was überall gleich ist, gibt es nur einmal:** für Mitglieder auf der Startseite von WexApps (Konto, Datenschutz, Kontakt & Feedback), für den Super-Admin in WexSuperAdmin (Datenschutz, Ansprechpartner, Gruppen, App-Links, Intro). Eingebettete Apps verweisen mit `wexAcctCard()`, `wexAcctGo('ds')` bzw. `wexAcctGo('fb:Kürzel')` dorthin, Verwaltungsteile mit `data-wexadm="priv|verein"`. Keine zweite Bearbeitung in einer App bauen.

## Kontakt & Feedback und Backups (Pflicht in jeder Wex-App, auch in neuen)
- **„Nur Vorname“ (`users/{uid}.vn`, stellt nur der Super-Admin in WexSuperAdmin ein):** Der Server schreibt `pubnames/main` (`functions/names.js`). Jede App startet `wexNmStart({ F, db, uid, on })`, sobald die Person freigeschaltet angemeldet ist, und zeigt Namen anderer Mitglieder immer mit `wexNm(uid, name)`. Verwaltung und Kasse zeigen den vollen Namen. Push-Texte an Mitglieder: `names.pub(uid, name)`. Gespeichert wird immer der volle Name.
- **Spitznamen:** `users/{uid}.nick`, eingeschaltet über `config/names.nick` (WexSuperAdmin → Einstellungen), verteilt über `pubnames/main.k`. Wo Mitglieder den Namen anderer in Listen sehen: `wexNkH(uid, wexNm(uid, name))` (Spitzname groß, Name darunter), in einer Zeile `wexNkT(…)`. Nie nur den Spitznamen zeigen. Push, Verwaltung und Kasse: echter Name. Eingabe nur über `wexNick()` im Kern (`data-wexnick`).
- **Mitgliederliste (`wexPeople` im Kern):** Eine für alle Apps, Knopf oben vor „?“ kommt mit `wexNmStart` von selbst. Daten nur aus `pubnames/people` (Server, `functions/names.js`): Name bzw. Kurzform, Gruppe, ob Chat; nie E-Mail, Nummer, Stunden oder Beträge. `users/{uid}.nl` blendet aus und wird nur vom Super-Admin gesetzt; Mitglieder können sich nicht selbst ausblenden. Namen in Listen antippbar machen mit `data-wexp="uid" data-wexpn="Name"`. Keine zweite Personensuche bauen.
- **Kontakt & Feedback:** Neue Apps binden `wexContact({ app, ver, F, db, user, name })` aus `core/wex-base.js` ein und rufen `sync()` in `footRender` auf (Vorbild: WexUmzug). Nachrichten landen in `msgs` und damit im Posteingang der Admin-App; `info` beginnt mit „{App-Name} v{Version}“. Neue App zusätzlich in `CL_REPOS` (Admin) und `REPOS` (`functions/claude.js`) eintragen. Strichliste und Stundentracker haben eigene Formulare mit gleichem Ziel.
- **Ein Posteingang:** Der Super-Admin liest und beantwortet alles (`msgs`, dazu `stdmsgs` an Stunden-Admins) nur in WexSuperAdmin. Andere Apps zeigen ihm nur die Zahl der neuen Nachrichten und einen Knopf mit `data-wexadm="inbox"`. Stunden-Admins behalten ihren Posteingang im Stundentracker. Keine weiteren Posteingänge bauen.
- **Meldungen an Claude (GitHub):** Claude läuft in der Action nur mit Rechten auf einen eigenen Branch in einem Repo. Live stellen und Weitergeben an andere Repos (`### Weiter in`) macht der Server (`functions/claude.js` in wexhainis-strichliste) auf Tipp des Super-Admins oder mit „Direkt live“. Nie einen Schlüssel mit Schreibrecht in die Action geben (öffentliche Repos). Offene Fragen, `functions/` und Zugriffsregeln gehen nie ohne Tipp live, `.github/` nur direkt auf GitHub. `claude.yml` in allen Repos gleich halten.
- **Fehler mit Screenshot:** `wex-base.js` erkennt Programmfehler und Fehler-Hinweise („Fehler: …“) und bietet „Melden“ an; `wexContact` schreibt `msgs/{id}` (`err` = technische Details, `shot: true`) und `msgShots/{id}` (Bild, liest nur der Super-Admin). Apps mit eigenem Formular rufen `wexContact({ …, silent: true })` auf und danach `sync()`. We(x) Chat und jede App mit privaten Inhalten: Bild unkenntlich (`PRIV` in `wexShot`) – nie lockern. Screenshots nie an GitHub geben oder sichern (`msgShots` nur in `KNOWN`). Fehler-Hinweise in Apps immer mit „Fehler:“ beginnen, sonst werden sie nicht erkannt.
- **Backups:** Jede App wird jede Nacht automatisch gesichert. Neue App in `APPS`, ihre Bereiche in `PARTS` (Auswahl beim Einspielen) und ihre Sammlungen in `KNOWN` von `wexhainis-strichliste/functions/backup.js` eintragen sowie in `BKAPPS` der Admin-App. Fehlt der Eintrag, sichert der Server die unbekannten Sammlungen unter „Weitere“ (nur Dokumente der obersten Ebene, keine Untersammlungen).
- **Zurücksetzen:** Jede App lässt sich in WexSuperAdmin (Mehr → Backups → Zurücksetzen) teilweise oder ganz leeren. Neue App oder neue Sammlung in `RESET` von `wexhainis-strichliste/functions/reset.js` eintragen, die Admin-App zeigt sie dann von selbst an. Was nicht im Backup steht, bekommt `nobk`. Hat die Sammlung ein Datum, `old` setzen („Nur Älteres“), und für jede App sinnvolle Vorschläge in `sets` anbieten. Personen, Freigaben, Datenschutz-Bestätigungen, Geräte und Blockierungen gehören nie dazu. Die Apps selbst haben kein eigenes Zurücksetzen (Ausnahme: ein einzelner Tag in der Strichliste).
- Neue Sammlungen vorhandener Apps ebenfalls dort ergänzen (`cols` und `KNOWN`; bei Strichliste/Stundentracker in deren `BACKUP_COLS`).
- **Nie sichern:** Geräte-Kennungen, Schlüssel und private Nachrichten. Einzel- und Gruppenchats darf auch der Super-Admin nicht lesen, Backups sind für ihn aber lesbar – darum enthält das Chat-Backup keine privaten Nachrichten.
- **Einspielen darf keine Push auslösen:** Funktionen auf „Dokument angelegt“ müssen alte Einträge überspringen (Vorbild: `chatPush`).

## Weiterleitung zu WexApps (jede Mitglieder-App, auch neue)
- `users/{uid}.apps` = Freigabe für WexApps (zählt erst, wenn `config/appsapp.gate` an ist), `users/{uid}.appsGo` = wird aus den anderen Apps weitergeleitet. Beides setzt nur der Super-Admin (Admin-App → Zugriffe).
- Neue App: im Kern (`wex-base.js`, Tabelle `APP` bei `wexHubGo`) mit ihrem Kürzel aus WexApps eintragen und `if (wexHubGo(userDoc)) return;` aufrufen, sobald das Profil geladen ist. Links mit anderen Parametern als `go`, `e`, `scan` werden nicht weitergeleitet – neue harmlose Zielparameter dort ergänzen.
- **Umleitungs-Seite** (`viaShow` in `wexhainis-apps/index.html`): Beim Weiterleiten merkt der Kern `wex_via`, WexApps zeigt dann die Umleitungs-Wespe (`wexWait('umleitung')`) und die Anleitung je Browser (`insGuide`, auch für den normalen Installationshinweis). Schritte nur dort ändern. Die Seite schließt sich nie von selbst, nur über „Weiter“.
- **Push läuft für Weitergeleitete nur über WexApps** (`functions/hub.js` im Strichliste-Repo, Geräte in `appsPushTokens/{uid}`): Jeder Versand muss vor dem Senden `hub.swap(snaps, Kürzel)` aufrufen, in den Daten `a: Kürzel` mitschicken und ungültige Kennungen mit `hub.drop`/`hub.lost` behandeln (Vorbild: `pushTo` in `chat.js`). Ohne WexApps-Gerät geht alles wie bisher über die einzelne App. Neue App mit Push: Kürzel in `PAPP` (`wexhainis-apps/sw.js`) und `PSK` (`wexhainis-apps/index.html`) eintragen und in der App `wexHubPush(uid)` beachten. Push-Anmeldung in WexApps, We(x) Chat und neuen Apps immer über `wexPushTok` (Kern), nicht über das Messaging-SDK, weil das SDK je Adresse und `appId` nur eine Kennung verwaltet.
- **Antippen einer Push führt an die passende Stelle:** Jeder Versand schickt ein genaues Ziel `go` mit (Liste als Kommentar über `pushTo` in `functions/index.js`). Die App wertet es beim Start (`?go=…`, warten bis die Daten geladen sind) und über die Service-Worker-Nachricht `{ go }` aus. Nachrichten nur an den Super-Admin gehen in WexApps in die Admin-App (`admGo` in `wexhainis-apps/sw.js`, `hubRoute` in `index.html`, `pushGo` in der Admin-App). Neue App: in `PAPP` (sw.js) eintragen und in `dotOf`/`dotSync` ihren roten Punkt ergänzen.

## Nur eine Kontoverwaltung (WexApps)
Ist eine App in WexApps eingebettet (`wexOneAcct()` aus wex-base.js), gibt es Profilbild, Mitgliedsnummer, Passwort, Darstellung, Konto löschen, Abmelden und (bei Weiterleitung, `wexHubRoute(me)`) Benachrichtigungen nur im Konto auf der Startseite von WexApps (`acctOpen`/`wexAcctOpen` in `wexhainis-apps/index.html`). Die App blendet dann den Namens-Knopf oben aus, ihr Reiter „Konto“ heißt „Mehr“ und enthält `wexAcctCard()` plus nur das, was allein diese App betrifft. Eigenständig geöffnet bleibt das volle Konto. Neue Apps und neue Konto-Einstellungen genauso bauen: Allgemeines in WexApps, App-Eigenes unter „Mehr“; auf `wexav` (neues Profilbild) hören und bei Bedarf `window.wexOut`/`wexOutWarn` setzen.

## Kosten-Schätzung pflegen (jede App, auch neue)
Die Admin-App schätzt unter Mehr → Kosten & Nutzung die Monatskosten aller Apps.
- Pflicht bei jeder neuen App und Funktion: Ändert sie die Kosten (Lese-/Schreibvorgänge, Server-Funktionen, Zeitpläne, Dateien, Downloads, bezahlte Dienste), im selben Zug die Schätzung in `wexhainis-admin/index.html` anpassen, `KO_STAND` (Datum, was) setzen und dem Nutzer die Wirkung in Euro nennen – auch wenn es 0 € sind.
- Neue App: `KO_APPS` und `KO_DEF.apps`. Server-Funktionen: `KO_FN`, `KO_JOBS`, `KO_RUNS`, `KO_SRVR`; Abgleich mit `node tools/kosten.js` (Strichliste). Kostet etwas nur bei eingeschaltetem Schalter, den Schalter mitrechnen (Beispiel `koDmR`). Neuer bezahlter Dienst: eigene Zeile in `koCalc`, Preis nur nach Prüfung auf der Preisseite.

## Name der Strichliste
Für Mitglieder heißt sie „Getränke“ (Listen, Kacheln, Spalten) bzw. „Getränke-App“ (in Sätzen), nie „Strichliste“. Ausnahme: „Meine Strichliste“ (der eigene Zettel in der App). Repo, Adresse, Dateinamen, Funktionen und Code behalten `strichliste`.

## Link-Vorschau, 404-Seite, Suchmaschinen (gilt für alle Apps, auch neue)
- Jede App hat im Kopf `robots` = `noindex, nofollow`, `description` und `og:…` sowie `share.jpg` (Vorschaubild, 1200 × 630, mit voller Adresse) und `404.html`. Texte dort nie mit Namen von Mitgliedern.
- `share.jpg` und `404.html` nicht von Hand ändern: `node share.js [app …]` in `wexhainis-chat/ae/quelle/` baut sie. Neue App: Zeile in `A` ergänzen. Adressen, die zu keiner App gehören (`…github.io/wexhainis`), fängt das Repo `firestorm1902.github.io` ab: `node share.js start`. Diese Seite zeigt nur den Hinweis, bewusst ohne App-Auswahl. Dort nie einen Service Worker anlegen. Neues Bild: `?v=` bei `og:image` erhöhen.
- Service Worker speichern nur Antworten mit `ok`, damit die 404-Seite nie als Startseite im Offline-Speicher landet. Keine `robots.txt` mit Sperre: Sonst sehen Suchmaschinen das `noindex` nicht.

## Offline-Standard (gilt für alle Apps, auch neue)
- Service Worker löscht beim Aktivieren **nur eigene** alte Caches (Namens-Präfix der App), nie alles: alle Apps teilen sich den Speicher von `firestorm1902.github.io`. Vorab gesichert werden App-Seite, WexCore (`WEXCORE`) und Firebase; offline zuerst aus dem eigenen Cache lesen.
- Netzanzeige mit `wexNetT(online)` aus dem Kern, neu zeichnen bei `online`, `offline` und `wexpend` (zählt wartende Einträge, auch nach Neustart). Neue Hintergrund-Schreibvorgänge („gelesen“, „zuletzt da“) in `pendOk` im Kern ausnehmen.
- Schreibvorgänge an Knöpfen über `wexSend(fn, late)` abwarten, damit ohne Netz nichts hängt. Transaktionen gehen offline nicht: vorher eine klare Meldung zeigen.

- **Interner Kommentar der Kasse** (`paynotes/{Zahlungs-ID}`): sehen nur Kasse, Vorstand und Super-Admin. Nie in `pays`, `payreq`, Beleg, Rechnung, Historie oder Push schreiben, denn das kann das Mitglied lesen.

## Kassenzettel (`kzettel`, `kzettelImg`, `paydata`)
- Admins und Kasse laden Auslagen hoch, `st`: `new` (nur gespeichert) → `open` (Kasse soll zahlen) → `paid` / `no`. Beschreibung über `BON` in `index.html`. Solange ein Zettel bei der Kasse liegt, ist er gesperrt (erst zurückziehen). Bezahltes löscht nur der Super-Admin.
- Lesen des Zettels nur mit `core/wex-bon.js` auf dem Gerät. Das Foto nie an einen Dienst von außen geben. Ergebnisse immer vom Menschen prüfen lassen.
- `paydata/{uid}` (IBAN, PayPal, Telefon, E-Mail) sehen nur die Person, die Kasse und der Super-Admin, nicht der Vorstand. Nie in `kzettel`, Historie, Excel oder Push schreiben.
- Backup: Angaben in der täglichen Datei, jedes Foto einmal unter `backups/kassenzettel/` (`functions/bon.js`: `saveImg`, `loadImg`). Fotos nie in die täglichen Dateien nehmen, sonst liegt jedes Bild 30-mal im Speicher.

## Zahlungsaufforderung mit Nummer (`payask`, `zahlnr`)
- Jede Aufforderung nur über `askSend()` senden: Es speichert Nummer (`zahlnr/Z-JJJJ-0001`, nur Anlegen erlaubt) und `payask/{uid}` zusammen. `zahlnr` bleibt nach dem Bezahlen, damit die Kasse die Nummer vom Kontoauszug findet (`kaNrFind`).
- Überweisungsdaten nur über `payBox()`, Verwendungszweck nur über `payZweck()`, GiroCode nur über `payEpc()` (Umlaute umgeschrieben). Mitglieder lesen `zahlnr` nie, ihre Nummer steht in `payask.nr`.

## Familie (`fam/{Mitglied}`)
Verwaltet wird die Familie in WexApps auf der Startseite (`famHome`/`famAct`); in Getränke und WexUmzug gibt es die Verwaltung nur ohne WexApps (`wexOneAcct()`). Änderungen an Texten oder Abläufen deshalb an beiden Stellen. Der Super-Admin ordnet in WexSuperAdmin → Familien direkt zu (`st: ok`, `by`; Regel `famSupOk`), nie `show`. „Kind ohne Handy“ nutzt `wexKidPick` (Kern): Suche nach Namen ohne Konto aus eingelesenen Umzugslisten (`umzListe`, op guests/assign), auch für Mitglieder ohne WexUmzug; der Super-Admin bekommt eine Push (`admin:fam:Mitglied`).
`{ payer, st: open|ok|no|out, t, at, n, pn, lim?, show? }`. Jede Person bucht selbst, bezahlt wird vom Zahler (`payer`). Nur eine Ebene; wer mitbezahlt wird, zahlt nicht für andere.
- **Der Zahler sieht nur Beträge**, nie was und wann die anderen getrunken haben: Summen nur über die Server-Funktion `strichlisteFamilie`. Ausnahme: Das Mitglied gibt seine Getränke selbst frei (`show`). Auch Rechnung und Beleg zeigen je Mitglied nur die Summe. Regeln für `scans`/`buscosts` nicht für den Zahler öffnen.
- Offener Betrag eines Mitglieds immer mit `owe()` (nicht `myOpen()`), in der Kasse immer über `kasseRows()`/`kaRow(uid)`/`kaPays(r)`: eine Zeile je Familie.
- Zahlungen und Gutschriften immer über `paySplit` + `payWrite` buchen: Teile je Person mit `fam` (Zahler) und `grp` (gemeinsame Nummer). So stimmt jedes Einzelkonto auch nach dem Verlassen. Storno und Löschen betreffen alle Teile (`payParts`).
- **Limit** (`lim`, Euro je Monat, nur Getränke) setzt der Zahler; es meldet nur (`limitFamilie`), sperrt nie. **Tages-Nachricht** an den Zahler nach dem Abschließen (`tagFamilie`), nur Gesamtbetrag.
- **Kinder ohne Handy** (`famkids/{Mitglied}` = `{ k: [Namen], t }`): Buchung auf das eigene Konto mit `scans.kid` = Name. Nie Alkohol (App und Regeln). `kid`-Buchungen zählen nicht in Zähler, Bestenliste und Easter Eggs (`summarize`, `adjustCounters` nur ohne `kid`).
- **Bus-Check-in ohne Konto:** Die Admin-Suche zeigt auch Namen aus Umzugslisten (`g_…`) und Kinder ohne Konto (`k_…`), geladen über `umzListe` (`op: 'buspers'`, nur Getränke-Admins). Nur Check-in, nie Buskosten. Bekommt die Person ein Konto, zieht der Check-in mit um (`busUmzug`).
- **Buchung nachtragen ohne Konto** (`nbGet`, `nbKid`, `nbIs`): Kind = Buchung auf dem Elternkonto mit `kid` (kein Alkohol). Name aus einer Liste = eigene Buchung unter `g_…`, offen in der Kasse mit „(ohne Konto)“, keine Zahlungsaufforderung, keine Bestenliste (`cntScan`, `summarize`, `expectedDay`). Bekommt die Person ein Konto, ziehen Buchungen und Zahlungen um (`geldUmzug`).
- Dieselbe Zuordnung steht an drei Stellen: `kaPayer` (Strichliste), `famPayer` (WexSuperAdmin), `famRoot` (`functions/familie.js`). Zusammen ändern.

## Zahlungen: zwei Daten
`pays.t` = eingegangen am (`payDate()`, zurückdatiert = 12:00 Uhr), `pays.at` = gebucht am. Neue Buchungen immer mit `at`. Anzeige über `payAtTx(p)`; bei alten zurückdatierten Zahlungen fragt `patLoad` einmal den Anlagezeitpunkt beim Server ab.

## Aktionen an mehrere Personen
Aufforderungen, Mails, Erinnerungen, Rechnungen usw. an mehrere Personen immer vorher mit `wexPickList` (Kern) auswählen lassen: alle angehakt, einzeln abwählbar.

## Ladeanimationen
- Jeder Excel- oder CSV-Export (auch neue) zeigt die Tabellen-Wespe: `wexXls(async bereit => { …bauen…; await bereit(); …speichern… })` aus dem Kern.
Nur über den Kern: `wexWait(art, text, klein)` und `wexWaitBox(art, text)` (siehe `core/README.md` im Stundentracker). Nur dort, wo man wirklich wartet; kurze Listen behalten `.skel`. Fortschritt über `[data-kwt]` ändern, nicht neu zeichnen. Immer kurz sichtbar: beim **ersten** Laden (noch keine Daten da) vor dem Anzeigen `await wexHold(t0)`, mindestens 1,6 s; beim Aktualisieren vorhandener Daten nie warten.

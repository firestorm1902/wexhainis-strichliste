# Testlauf für die Übungen (demo/guide.js)

Klickt jede Übung Schritt für Schritt durch und meldet je Schritt: markierter Knopf, ob „Zeig mir, wo ich tippen soll“ einen Hinweis zeigt, und ob der Schritt erfüllt wird.

```
# im Ordner über den Repos (die App lädt den Kern unter /wexhainis-stundentracker/core/)
python3 -m http.server 8793 &
cd wexhainis-strichliste/tools/uebungen-test
for t in member membus admin adminbus lager kasse; do NODE_PATH=$(npm root -g) node walk.js $t; done
```

Jede Übung muss mit `ENDE` und `Seitenfehler: []` enden. Bei `STOP` liegt ein Bildschirmfoto unter `/tmp/uebung_<übung>_<schritt>.png`.
Ändert sich die Oberfläche, die Aktionen in `acts.js` mit anpassen.

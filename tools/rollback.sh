#!/usr/bin/env bash
# Alle Wex-Apps auf einen gesicherten Stand zurücksetzen.
#   tools/rollback.sh 2026-12-23            nur prüfen, nichts wird veröffentlicht
#   tools/rollback.sh 2026-12-23 --los      zurücksetzen und veröffentlichen
#   … --nur umzug,chat                      nur einzelne Apps
# Der alte Stand kommt aus dem Branch rollback/<Datum> jedes Repos und wird als NEUER Commit auf main gelegt (Verlauf bleibt erhalten, kein Force-Push).
# Die Version wird dabei hochgezählt, sonst bekämen die Handys den alten Stand nicht. Regeln und Funktionen veröffentlicht der Push auf Strichliste automatisch.
# Daten in der Datenbank bleiben unverändert.
set -euo pipefail
D=${1:?Datum fehlt, z. B. 2026-12-23}; shift; LOS=0; NUR=stundentracker,strichliste,umzug,chat,apps,admin
while [ $# -gt 0 ]; do case $1 in --los) LOS=1;; --nur) NUR=$2; shift;; *) echo "Unbekannt: $1"; exit 1;; esac; shift; done
T=$(mktemp -d); trap 'rm -rf "$T"' EXIT
for a in ${NUR//,/ }; do
  r=wexhainis-$a; git clone -q "https://github.com/firestorm1902/$r.git" "$T/$r"; cd "$T/$r"
  git rev-parse -q --verify "origin/rollback/$D" >/dev/null || { echo "$r: Branch rollback/$D fehlt"; exit 1; }
  jetzt=$(grep -oE "const APP_VERSION = '[0-9.]+'" index.html | grep -oE '[0-9.]+'); mv=${jetzt%.*}; neu=${mv%.*}.$((${mv##*.} + 1)).0
  git read-tree -u --reset "origin/rollback/$D"
  [ "$a" = strichliste ] && git checkout -q origin/main -- tools/rollback.sh
  alt=$(grep -oE "const APP_VERSION = '[0-9.]+'" index.html | grep -oE '[0-9.]+')
  sed -i -E "s/const APP_VERSION = '[0-9.]+'/const APP_VERSION = '$neu'/" index.html
  sed -i -E "s/^(const VERSION = '[^0-9']*)[0-9.]+'/\1$neu'/" sw.js
  grep -q "APP_VERSION = '$neu'" index.html && grep -qE "^const VERSION = '[^0-9']*$neu'" sw.js || { echo "$r: Version nicht gesetzt"; exit 1; }
  git add -A; git commit -qm "Rollback auf den Stand vom $D ($alt), veröffentlicht als $neu"
  echo "$r: live $jetzt → Stand $alt als $neu ($(git diff --stat origin/main HEAD | tail -1 | xargs))"; cd "$T"
done
[ $LOS = 1 ] || { echo "Nur geprüft, nichts veröffentlicht. Mit --los zurücksetzen."; exit 0; }
for a in ${NUR//,/ }; do (cd "$T/wexhainis-$a" && git push -q origin HEAD:main && echo "wexhainis-$a veröffentlicht"); done

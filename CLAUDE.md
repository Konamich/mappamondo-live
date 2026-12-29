# Mappamondo Live: guida per riprendere il lavoro

App web installabile (PWA): globo 3D con aerei, navi, treni, satelliti, meteo ed eventi in diretta.
Chi la usa non è un programmatore: rispondere **in italiano**, semplice, dire cosa è stato provato davvero e cosa no.
Requisiti fissi: tutto gratuito, dati reali e live, l'app non deve mai bloccarsi, compatta e pensata per il telefono.

## Dove gira

- App: <https://konamich.github.io/mappamondo-live/>. Ogni push su `main` la controlla e la pubblica (`.github/workflows/pubblica.yml`).
- Server: <https://mappamondo-live.onrender.com> (Render gratuito, 0,1 CPU, 512 MB, 5 GB di traffico al mese). Si addormenta dopo 15 minuti.
  **Non si aggiorna da solo**: se cambia `server/`, serve *Manual Deploy → Deploy latest commit* su Render; se cambia `render.yaml`, *Manual sync* del Blueprint.
- Sul Mac: `avvia.command`, porta 8765.

## Com'è fatto

- `web/app.js` globo, interfaccia, schede; `web/net.js` unica porta per i dati; `web/sky.js` "Punta il cielo"; `web/sw.js` avvio senza rete.
- `server/server.py` proxy; `ground.py` ed `extra.py` mezzi; `world.py` meteo ed eventi; `routes.py` tratte (`python3 server/routes.py build` crea `routes.db`).
- Solo libreria standard di Python, nessuna compilazione, librerie JS in `web/vendor/`.
- `api(percorso)` prova il server, poi la fonte diretta, poi l'ultimo dato buono. Con il server in modalità leggera (`LITE=1`, automatica su Render) il server dà solo aerei, treni italiani, Paesi Bassi, Helsinki, navi norvegesi e tratte.

## Regole

- A ogni modifica in `web/` aumentare la versione `V` in `web/sw.js`; un file nuovo va aggiunto anche a `SHELL` e al controllo nel workflow.
- Mai chiavi o dati personali nel repository: è pubblico.
- Rispettare le fonti. SondeHub: mai interrogazioni ripetute, al massimo una all'ora e solo a strato acceso. Open Waters AIS: solo dal browser, 100 gradi quadrati, uso non commerciale, citare la fonte. OpenSky anonimo: una fotografia mondiale ogni 15 minuti.
- Tenere basso il traffico (circa 11 MB l'ora per telefono dal server) e il lavoro del server.
- ViaggiaTreno funziona solo in `http` e con uno User-Agent da browser. La posizione dei treni italiani è stimata e va detto.
- Testi che arrivano da fuori (link condivisi, fonti) sempre con `esc()`.

## Come provare

`LITE=1 PORT=8766 python3 server/server.py` (sul Mac aggiungere `SSL_CERT_FILE=/etc/ssl/cert.pem`), poi aprire in formato telefono.
Provare sempre: server spento e riacceso con l'app aperta, ricerca di un luogo, scheda, link condiviso, nessun errore in console.

## A che punto siamo

Confermato su un telefono vero: "Punta il cielo". Non ancora misurato: il risveglio del server dopo una pausa.

**In lavorazione: tabellone delle stazioni italiane.** Niente ancora scritto, solo la fonte verificata:

- `/partenze/{codice}/{data}` e `/arrivi/{codice}/{data}` con `extra.vt_get`; la data è quella usata in `ItalyTrains.discover`.
- Campi utili: `compNumeroTreno`, `destinazione` o `origine`, `orarioPartenza` o `orarioArrivo` (ms), `ritardo` (può mancare), `binarioEffettivoPartenzaDescrizione` e `binarioProgrammatoPartenzaDescrizione` (o `…Arrivo…`), `inStazione`, `nonPartito`, `provvedimento` (0 = regolare; altri valori = variazione o soppressione, da verificare).
- Il treno sulla mappa ha id `it{codOrigine}-{numeroTreno}-{dataPartenzaTreno}`.
- Stazioni con coordinate in `server/data/it-stations.json` (3.179, di cui 37 principali). Esempi: Bergamo `S01529`, Milano Centrale `S01700`.
- Idea: stazioni principali sempre visibili, le altre da vicino; toccandone una, due schede Partenze e Arrivi con orario, ritardo, binario; toccando un treno lo si segue sul globo. Pulsante anche nei risultati della ricerca per luogo. Cache di circa 45 secondi sul server.

Le altre idee sono in `PROPOSTE.md`.

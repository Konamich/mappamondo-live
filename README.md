# Mappamondo Live

Globo 3D con aerei, navi, treni, mezzi pubblici, satelliti, meteo, fulmini, terremoti e lanci di razzi in diretta.
Si installa sul telefono come un'app.

**App: <https://konamich.github.io/mappamondo-live/>**

## Sul telefono

- **iPhone**: apri il link in Safari → Condividi → *Aggiungi alla schermata Home*.
- **Android**: apri il link in Chrome → *Altro* → *Installa come app*.

## Come fa a non bloccarsi

L'app chiede i dati al server; se il server è spento o lento legge le fonti direttamente dal telefono e torna al server appena risponde. Ogni richiesta ha un tempo massimo e, se una fonte cade, resta l'ultimo dato buono.

| Dati | Senza server | Con il server |
|---|---|---|
| Navi di tutto il mondo (nella zona inquadrata), treni di Finlandia, Norvegia, USA e Canada, Boston | ✓ | ✓ |
| Satelliti, meteo, fulmini, terremoti, incendi, lanci, palloni sonda | ✓ | ✓ |
| Aerei, treni italiani e tabelloni delle stazioni, Paesi Bassi, Helsinki | – | ✓ |

Il pallino in alto dice come va: verde = tutto in diretta, arancione = senza server, rosso = senza rete.

## Server

Serve solo Python 3 e `curl`, già presenti sul Mac: doppio clic su `avvia.command`, poi <http://localhost:8765>. Se si ferma riparte da solo.

`condividi.command` crea un link pubblico temporaneo con [cloudflared](https://github.com/cloudflare/cloudflared/releases) in `tools/cloudflared`. Quel link si può incollare nell'app in *Altro → Indirizzo del server*.

### In cloud

`render.yaml` crea il server gratuito su [Render](https://render.com) in modalità leggera (`LITE=1`): tiene solo aerei, treni italiani, Paesi Bassi e Helsinki, il resto lo legge il telefono. Si ferma dopo 15 minuti senza visite e riparte da solo in circa un minuto. Il suo indirizzo va in `web/config.json`.

| Variabile | A cosa serve |
|---|---|
| `PORT`, `HOST` | porta e indirizzo (8765, 0.0.0.0) |
| `LITE` | `1` = modalità leggera per il cloud |
| `DATA_DIR` | cartella per la cache |
| `OPENSKY_CLIENT_ID`, `OPENSKY_CLIENT_SECRET` | aerei del mondo ogni 90 s invece di 15 min |

Le chiavi non vanno mai nel repository, solo nelle variabili d'ambiente.

## Struttura

- `web/` l'app: `app.js` globo e interfaccia, `net.js` rete e fonti dirette, `sw.js` avvio senza rete
- `server/` raccolta dei dati: `ground.py`, `extra.py` mezzi; `world.py` meteo ed eventi; `routes.py` tratte dei voli

Ogni modifica su `main` viene controllata e pubblicata in automatico.

## Fonti

OpenSky, adsb.lol, adsb.fi, adsbdb, hexdb, Virtual Radar Server standing-data, Digitraffic, [Open Waters AIS](https://openwaters.io/ais/), [AISHub](https://www.aishub.net), Kystverket e BarentsWatch (licenza NLOD), Amtraker, Entur, MBTA, OVapi, HSL, ViaggiaTreno, SondeHub, CelesTrak, Launch Library 2, RainViewer, Open-Meteo, NASA GIBS ed EONET, clouds.matteason.co.uk, Blitzortung, NWS/SPC, GDACS, USGS, OurAirports. I dati restano dei rispettivi proprietari e servono per uso personale e non commerciale.

Librerie incluse: three.js, topojson-client, world-atlas, satellite.js.

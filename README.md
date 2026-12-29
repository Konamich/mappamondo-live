# Mappamondo Live

Globo 3D con aerei, navi, treni, mezzi pubblici, satelliti, meteo, fulmini, terremoti e lanci di razzi in tempo reale.

## Avvio (Mac)

Serve Python 3, senza altre installazioni: doppio clic su `avvia.command`, poi apri <http://localhost:8765>.

`condividi.command` crea un link pubblico temporaneo; richiede [cloudflared](https://github.com/cloudflare/cloudflared/releases) in `tools/cloudflared`.

La chiave di aisstream.io (navi di tutto il mondo) si inserisce nell'app e resta solo nel file locale `config.json`, escluso dal repository.

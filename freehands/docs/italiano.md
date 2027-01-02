# Freehands 1.7.0-rc.1 · Italiano

Due icone dentro la casella dei messaggi, accanto al pulsante di invio di Pi (**Send**), ti permettono di parlare con l’agente della sessione corrente:

- **Registra** (microfono): crea una singola nota vocale e rivedila prima di premere **Invia a Pi**.
- **Live** (onda sonora): avvia **Parla con Pi** a mani libere. **Quando fai una pausa, Freehands invia la trascrizione senza conferma.**

Passa il puntatore su un’icona per leggerne il nome e la funzione. Mentre registri o parli, nello stesso punto compaiono le icone che mostrano lo stato e permettono di fermare, silenziare o uscire.

In entrambi i casi ti rivolgi all’agente anche nelle chat tra persone. La trascrizione può contenere errori. L’agente può usare strumenti e generare costi. Chiunque abbia accesso alla conversazione può leggere i messaggi.

Per una chiamata Live separata con Codex o un’API, fai clic destro sull’icona **Live**, oppure selezionala e premi ↓, per aprire **Fornitore e modello**. Un clic normale avvia invece Parla con Pi.

## Configurazione obbligatoria

Installa il plugin una sola volta per Pi (vedi **Installazione e aggiornamenti**). Accedi come **proprietario di Pi** sul computer che esegue Pi. Usa l’app locale o Chrome su `http://localhost` o `http://127.0.0.1` con la porta effettiva di Pi. Non sono supportati accessi remoti, tunnel o porte inoltrate. Apri una conversazione esistente, non archiviata, con permessi di lettura e invio.

**Scelta consigliata per Registra e Parla con Pi:** installa `prxjai.voice.speech` con l’utente che esegue Pi. Dalla cartella principale del progetto affidabile (non dalla sottocartella `freehands/`), con Node 26, Rust/Cargo stabile aggiornato, compilatore nativo e curl:

Per usare direttamente la copia installata da GitHub, esegui questi comandi dallo stesso account. Se usi già la cartella del progetto, basta l’ultima riga.

```sh
sources=$(pi-roam paths --json | node -p 'JSON.parse(require("fs").readFileSync(0)).sources') &&
repo=$(pi-roam plugin sources --json | node -p 'JSON.parse(require("fs").readFileSync(0)).sources.find(s => s.running?.url === "https://github.com/PRJXAI/pi-roam-freehands" && s.state.kind === "ready" && s.plugins.includes("mauromedda.freehands")).repository') &&
cd "$sources/$repo" &&
node install-speech.mjs
```

Questo comando compila il servizio Rust per CPU e scarica da Hugging Face NVIDIA Parakeet TDT 0.6B v3 (25 lingue europee tra cui italiano e inglese, CC BY 4.0, conversione Q8_0 di handy-computer, circa 740 MB). Se hai già lo stesso modello, aggiungi il percorso assoluto del file GGUF. Il programma controlla SHA-256. Per fonti e licenze vedi `speech/THIRD-PARTY-NOTICES.md` nel progetto. Per gli aggiornamenti chiudi le chiamate, disattiva il plugin, ripeti il comando e riattiva Freehands.

Al primo avvio possono servire alcuni secondi prima che si apra il microfono. Il servizio accetta una sessione locale alla volta, azzera lo stato vocale tra le chiamate e si chiude dopo dieci minuti di inattività. Comunica tramite pipe private, senza porte di rete, telemetria o salvataggio dell’audio. I modelli restano in `~/.local/share/pi-roam-freehands/prxjai.voice.speech/`. Un’installazione danneggiata blocca la voce locale; non si passa a servizi remoti. Per disinstallare il servizio disattiva il plugin e rimuovi solo quella cartella.

**Microfono nativo opzionale per l’app Mac (anteprima 1.7).** Da una copia affidabile di questa anteprima, installa il plugin con `pi-roam plugin install .` se non usi già la stessa cartella. Il tag v1.6.0 indicato sotto non contiene questa opzione. Dopo aver installato il servizio Rust, con gli strumenti da riga di comando di Xcode e le chiamate chiuse, esegui `node install-microphone.mjs` dalla cartella principale. Il comando compila e firma localmente il componente Swift/Core Audio `prxjai.voice.microphone`, senza accendere il microfono.

1. Nell’app ufficiale Pi Roam su questo Mac fai clic su **Live** o **Registra**. La prima volta confronta le sei cifre accanto al pulsante di invio con quelle della finestra del Mac. Consenti solo se hai appena fatto clic e i codici coincidono. Anche macOS può chiedere il permesso. Tieni la finestra di Pi in primo piano. Un rifiuto interrompe il tentativo senza riprovare con WebKit.
2. I clic successivi con lo stesso accesso abbinato usano Core Audio. macOS gestisce i permessi e può richiederli dopo modifiche. Silenziare, ascoltare la risposta o rivedere una nota ferma la cattura. Cambiare finestra o conversazione, digitare o perdere l’accesso interrompe la cattura. **Live** invia a Pi solo le parole riconosciute. **Registra** restituisce l’audio alla pagina per la revisione a microfono spento. Il caricamento richiede **Invia a Pi**. Il componente non salva l’audio.
3. L’abbinamento vale per un solo server Pi, indirizzo locale e accesso del proprietario. In `~/.local/share/pi-roam-freehands/prxjai.voice.microphone/paired` si salva solo un hash. Per abbinare un nuovo accesso chiudi la chiamata e usa prima `node install-microphone.mjs --unpair`. Per tornare a WebKit usa `node install-microphone.mjs --remove`. Nessuno dei due comandi modifica i permessi di macOS.

I browser e le chiamate separate con altri fornitori continuano a chiedere i propri permessi. L’ingresso nativo richiede il servizio Rust, non MLX.

**Alternativa per Apple Silicon.** Solo se l’installazione Rust è assente, Freehands usa MLX Whisper large-v3-turbo su un Mac con chip Apple Silicon. Servono macOS 15 o successivo, `uv` e Python 3.12 di Homebrew. Non servono pacchetti linguistici Apple, Codex o un’API vocale. Con l’utente che esegue Pi, lancia questi comandi dalla cartella principale del progetto. L’ultimo scarica la [conversione MLX](https://huggingface.co/mlx-community/whisper-large-v3-turbo/tree/a4aaeec0636e6fef84abdcbe3544cb2bf7e9f6fb) di [OpenAI Whisper](https://github.com/openai/whisper#license). Controlla separatamente le condizioni di utilizzo: Freehands non ridistribuisce i pesi o i pacchetti Python.

```sh
uv venv --python /opt/homebrew/bin/python3.12 "$HOME/.local/share/pi-roam-freehands/whisper-v1"
uv pip install --only-binary=:all: --python "$HOME/.local/share/pi-roam-freehands/whisper-v1/bin/python" -r freehands/whisper-requirements.txt
"$HOME/.local/share/pi-roam-freehands/whisper-v1/bin/python" - <<'PY'
from pathlib import Path
from huggingface_hub import snapshot_download

snapshot_download(
    "mlx-community/whisper-large-v3-turbo",
    revision="a4aaeec0636e6fef84abdcbe3544cb2bf7e9f6fb",
    allow_patterns=["weights.safetensors", "config.json"],
    cache_dir=Path.home() / ".cache/huggingface/hub",
)
PY
```

Verifica che `weights.safetensors` e `config.json` siano in `~/.cache/huggingface/hub/models--mlx-community--whisper-large-v3-turbo/snapshots/a4aaeec0636e6fef84abdcbe3544cb2bf7e9f6fb/`. Freehands non scarica modelli durante l’uso.

## Registra una nota vocale

1. Premi **Registra** (microfono) e autorizza l’accesso al microfono. Puoi fare delle pause: il silenzio non interrompe la registrazione.
2. Premi **Ferma** (quadrato nel cerchio) oppure attendi l’arresto automatico dopo **28 secondi**. Il microfono si spegne. Nella casella dei messaggi compare l’allegato locale **Voice.wav** con la durata. Premi la **×** sull’allegato per scartarlo senza caricarlo.
3. Premi **Voice.wav** per aprire l’anteprima. Con **Ascolta** puoi riascoltare la registrazione più volte. Controlla la trascrizione generata in locale e correggila nell’anteprima. Non può essere vuota né iniziare con `/`. **Modificare il testo non cambia la registrazione.**
4. Premi **Invia a Pi** per inviare all’agente la registrazione e la trascrizione rivista in un unico messaggio. Il modello legge la trascrizione e non ascolta direttamente l’audio. Pi risponde una sola volta, per iscritto. Freehands non legge la risposta ad alta voce.

Fai clic fuori dall’anteprima o premi Esc al suo interno per chiuderla senza perdere le modifiche. Quando compare l’allegato puoi continuare a scrivere. Il normale pulsante di invio manda la bozza e gli altri file, non la nota vocale locale. Per annullare, premi la **×** sulla registrazione. Se nascondi la pagina, perdi l’accesso o cambi conversazione, la nota viene scartata.

## Parla con Pi

1. Premi una volta **Live** (onda sonora) e autorizza l’accesso al microfono se richiesto. L’ascolto parte subito. La bozza resta intatta.
2. Parla chiaramente per **meno di 26 secondi** e fai una pausa per inviare. Freehands riconosce la lingua in locale a ogni turno. Il servizio Rust la stima dalla trascrizione; le frasi brevi possono essere ambigue. Non è pensato per dettare testi lunghi.
3. Pi risponde in questa conversazione. Il microfono resta in pausa mentre Pi lavora e Freehands legge la risposta finale con una voce locale per la lingua rilevata. **L’ascolto riprende automaticamente**: puoi parlare di nuovo. **Silenzia** (microfono) sospende l’ascolto finché non premi **Riprendi**. **Salta audio** (triangolo e barra) interrompe la lettura.
4. Inizia a scrivere o premi **Torna al testo** (tastiera) per fermare l’audio. Le attività già inviate non vengono annullate. Controlla la conversazione prima di ripetere una richiesta.

**Non hai sentito Pi?** Controlla l’uscita audio, il volume e il tasto muto. Su macOS, all’avvio di Live e alla lettura di una risposta, Freehands verifica se l’audio è disattivato o il volume è a zero. Non cambia mai queste impostazioni. Prima della domanda successiva, premi **Riascolta la risposta di Pi** (altoparlante) per ripetere l’ultima risposta senza inviare di nuovo la richiesta o eseguire strumenti. Se la riproduzione non riesce o manca la voce locale, il microfono resta in pausa. Riprova con **Riascolta** oppure premi **Salta audio** per riprendere l’ascolto. Dopo 90 secondi di silenzio o di attesa in seguito a un errore di riproduzione, Live si chiude.

Live attende la risposta per cinque minuti. Se Pi completa nuovi passaggi, l’attesa si prolunga fino a un massimo di 30 minuti in totale. Alla scadenza, segui il lavoro in chat: non viene annullato né inviato di nuovo.

Con Rust una pausa di circa un secondo conclude il turno. La trascrizione può iniziare durante la pausa; nessun testo parziale viene inviato a Pi. Durante Live, se possibile, Freehands chiede al browser di tenere acceso lo schermo. Silenzia o esci per rilasciare il blocco. Cambiare conversazione o nascondere la pagina interrompe la sessione. Non c’è riconnessione automatica.

Un errore, per esempio l’agente occupato o il microfono bloccato, compare sopra le icone finché non fai clic altrove o premi Esc.

## Chiamata Live facoltativa

Per parlare con un servizio WebRTC separato, fai clic destro sull’icona **Live** nella casella dei messaggi, oppure selezionala e premi ↓, per aprire **Fornitore e modello**. Scegli Codex o un profilo API configurato, premi **Avvia chiamata Live** e autorizza il microfono. Aprire queste scelte non attiva il microfono e non contatta il fornitore. I comandi restano nella casella dei messaggi e la scelta non cambia il modello di Pi.

**La chiamata Live non attiva mai l’agente Pi.** Le trascrizioni di entrambe le voci compaiono solo in chat, a tuo nome, con le etichette **Live · Microfono** e **Live · Voce**. Chi ha accesso può leggerle anche dopo la chiamata. Pi può includere la chat recente nel contesto della prossima richiesta all’agente.

- Puoi interrompere la risposta. Se il modello lo supporta, segue automaticamente la lingua che parli a ogni turno.
- **Silenzia** disattiva il microfono senza chiudere la chiamata né interrompere l’audio in arrivo. **Riprendi** chiede nuovamente accesso al microfono. **Termina chiamata** ferma l’audio.
- Codex e Realtime inviano trascrizioni confermate. Freehands raggruppa i frammenti dell’API Live per voce dopo una breve pausa o con **Termina chiamata**. Le trascrizioni possono contenere errori. Un’interruzione può far perdere le ultime parole. Se il salvataggio fallisce, controlla la chat prima di ripetere la frase.

Nascondere la pagina, cambiare conversazione o perdere l’accesso o la connessione interrompe l’ascolto. Freehands non si riconnette e non cambia fornitore automaticamente.

### Codex App Server

Installa la CLI ufficiale per l’utente che esegue Pi. Percorsi controllati: `~/.local/bin/codex`, `/opt/homebrew/bin/codex`, `/usr/local/bin/codex`. Verifica con `codex login status`; se necessario usa `codex login` e scegli ChatGPT. Non condividere link o file di accesso. Scegli **Codex · Voce ChatGPT (v3)**. Verificato con CLI 0.179.0: WebRTC v3 sperimentale, voce scelta da Codex, accesso ChatGPT abilitato alla voce, senza chiave API.

**Sessione Codex separata, non un agente Pi isolato.** Freehands richiede una sessione effimera in sola lettura in una cartella vuota, disabilita vari strumenti e rifiuta le richieste di approvazione. Codex realtime non accetta l’isolamento completo: può ereditare impostazioni, usare i suoi strumenti e avviare attività senza le approvazioni di Pi. Controlla prima di ripetere una richiesta in Pi. Se non è accettabile, usa un’API affidabile.

### Configurazione API indipendente

Non servono Codex o ChatGPT. L’abbonamento ChatGPT non include la fatturazione API.

1. Sul server Pi, con l’utente che esegue Pi, crea con un editor privato il file regolare `~/.config/pi-roam-freehands/providers.json`. Prima di inserire chiavi verifica proprietario e permessi **0600**. Le cartelle sotto la home devono appartenere all’utente e non essere scrivibili da altri. Niente link simbolici. Per un nuovo file usa `umask 077`, poi `mkdir -p ~/.config/pi-roam-freehands` e l’editor. Se necessario usa `chmod 600 ~/.config/pi-roam-freehands/providers.json`. Non inserire chiavi nel plugin, in chat, registri o cartelle sincronizzate.
2. Tieni solo i profili necessari e sostituisci privatamente segnaposto, indirizzi e modelli. Il secondo esempio richiede un servizio locale compatibile già attivo.

```json
{
  "profiles": [
    {
      "id": "openai-live",
      "protocol": "live",
      "baseUrl": "https://api.openai.com/v1",
      "model": "gpt-live-1.2",
      "apiKey": "REPLACE_IN_PRIVATE_FILE"
    },
    {
      "id": "other-voice",
      "protocol": "realtime",
      "baseUrl": "http://127.0.0.1:8080/v1",
      "model": "local/voice",
      "transcriptionModel": "local/captions",
      "voice": "marin"
    }
  ]
}
```

3. Un profilo per scelta, con ID univoco minuscolo che inizia con una lettera; sono ammessi numeri e trattini singoli. `codex` è riservato. Indica una base HTTPS affidabile senza credenziali, query o frammenti. Chiave senza prefisso Bearer, solo sul server. HTTP o chiave assente solo su loopback esplicito. Nessun reindirizzamento. Salva e riapri **Fornitore e modello**. Un errore disattiva tutti i profili del file. Massimo 32 profili e 64 KiB.
4. **live** richiede negoziazione JSON WebRTC su `/live/sessions` (modello predefinito `gpt-live-1.2`). Freehands chiede `store: false`, senza garantire che il fornitore non conservi dati. **realtime** richiede modello, SDP multipart su `/realtime/calls`, rilevamento della voce e interruzioni. Opzioni `transcriptionModel` e `voice`: predefiniti `gpt-transcribe` e `marin`. Non bastano Chat Completions di testo o solo WebSocket.
5. Se non funziona, verifica permessi, rete WebRTC, base API, disponibilità del modello, quota o accesso Codex. Termina la chiamata prima di sostituire un profilo. Rimuovi la voce dal file per nasconderla e revoca la chiave presso il fornitore quando non serve più.

## Privacy, sicurezza e costi

**Registra e Parla con Pi:** il riconoscimento vocale è locale. Per il testo inviato valgono le normali regole di Pi sulla conservazione, sulla visibilità e sull’invio al fornitore del modello. L’agente non opera necessariamente in locale.

**Note vocali:** solo quando premi **Invia a Pi**, Freehands carica la registrazione originale (WAV mono a 16 kHz) come allegato tramite il plugin integrato `pi.files`. Il file viene salvato tra i normali allegati della sessione sul computer della conversazione, che può essere remoto. L’accesso dipende dai permessi di Pi. **Il file può rimanere sul computer anche se l’invio del messaggio non riesce.**

**Chiamata Live facoltativa:** il server Pi negozia la connessione e non invia le chiavi API al browser. Freehands non condivide la conversazione Pi con il fornitore Live. Audio ed eventi viaggiano via WebRTC verso il servizio scelto, che può ricevere dati di rete, voce e trascrizioni. Anche un servizio locale può inoltrare l’audio. Il fornitore può conservare dati e addebitare costi fino al termine della chiamata, anche a microfono spento. Le approvazioni di Pi non valgono per Codex.

Freehands non approva attività.

## Se qualcosa non funziona

Controlla lo stato del plugin, l’accesso locale come proprietario, i permessi della conversazione, l’installazione del servizio e i permessi dei file (oppure l’ambiente Python e la cache per Whisper). Verifica dispositivo di ingresso, voci installate, volume, permessi del sito e **Impostazioni di Sistema → Privacy e sicurezza → Microfono** per l’app o il browser.

## Installazione e aggiornamenti

Con Pi Roam 1.12.x in esecuzione, usa Git e la CLI come proprietario sul computer di Pi:

```sh
pi-roam plugin install https://github.com/PRJXAI/pi-roam-freehands@v1.6.0
```

Verifica la fonte e conferma. Se hai già installato Freehands da una cartella, rimuovi prima quella fonte: Pi non accetta due plugin con lo stesso nome. Controlla in `pi-roam plugin list` che `mauromedda.freehands` sia caricato. Non serve npm. Per parlare con Pi o registrare una nota completa anche la **Configurazione obbligatoria**. Il plugin non scarica modelli all’installazione.

Il comando blocca la versione 1.6.0. Per cambiare versione, chiudi le chiamate, esegui `pi-roam plugin remove https://github.com/PRJXAI/pi-roam-freehands` e installa il nuovo tag. Senza tag, segui il ramo principale e puoi usare `pi-roam plugin update https://github.com/PRJXAI/pi-roam-freehands`. La rimozione non cancella i modelli, gli allegati o i permessi del microfono.

Il codice originale di Freehands è distribuito con [licenza MIT](https://github.com/PRJXAI/pi-roam-freehands/blob/v1.6.0/LICENSE). I [componenti di terzi](https://github.com/PRJXAI/pi-roam-freehands/blob/v1.6.0/speech/THIRD-PARTY-NOTICES.md) mantengono le proprie licenze.

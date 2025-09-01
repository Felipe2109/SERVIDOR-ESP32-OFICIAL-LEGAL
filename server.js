// server.js
const express = require("express");
const cors = require("cors");
const fs = require("fs");
const path = require("path");
const morgan = require("morgan");
const { WebSocketServer } = require("ws");
const multer = require("multer");
const OpenAI = require("openai");

// carrega variáveis locais em .env (ambiente de desenvolvimento)
require("dotenv").config();

// ===== OpenAI =====
const openai = new OpenAI({ apiKey: process.env.OPENAI_API_KEY });

// ===== App =====
const app = express();
const PORT = process.env.PORT || 3000;

// logs e CORS
app.use(morgan("dev"));
app.use(cors());

// JSON pequeno (para rotas que usam JSON)
app.use(express.json({ limit: "1mb" }));

// pasta temporária de uploads (garantir que exista)
const uploadsDir = path.join(__dirname, "uploads");
if (!fs.existsSync(uploadsDir)) fs.mkdirSync(uploadsDir);

// multer para multipart/form-data ("audio" é o nome do campo)
const upload = multer({ dest: uploadsDir });

// Rota raiz
app.get("/", (req, res) => {
  res.send("Servidor do Assistente Virtual rodando 🚀");
});

/**
 * Função utilitária: salva Buffer em arquivo temporário .wav
 */
function salvarBufferComoWav(buffer) {
  const filePath = path.join(uploadsDir, `audio_${Date.now()}.wav`);
  fs.writeFileSync(filePath, buffer);
  return filePath;
}

/**
 * Handler principal de /voice:
 * - Aceita tanto multipart/form-data (multer) quanto raw (audio/wav, audio/*, application/octet-stream)
 * - Transcreve com Whisper
 * - Passa o texto para ChatGPT (assistente pt-BR)
 * - Responde { text: "..." }
 */
async function handleVoice(req, res) {
  let filePathToProcess = null;

  try {
    // 1) Identificar de onde vem o áudio
    if (req.file && req.file.path) {
      // multipart/form-data (campo "audio")
      filePathToProcess = path.resolve(req.file.path);
    } else if (req.body && Buffer.isBuffer(req.body) && req.body.length > 0) {
      // raw (audio/wav ou application/octet-stream)
      filePathToProcess = salvarBufferComoWav(req.body);
    } else {
      return res.status(400).json({ error: "Nenhum áudio recebido" });
    }

    // 2) Transcrever com Whisper
    const transcription = await openai.audio.transcriptions.create({
      file: fs.createReadStream(filePathToProcess),
      model: "whisper-1",
      // language opcional: "pt"
    });

    const textoUsuario = (transcription && transcription.text) ? transcription.text : "";

    // 3) Se não entender, devolve uma frase padrão
    if (!textoUsuario.trim()) {
      return res.json({ text: "Desculpe, não consegui entender. Pode repetir?" });
    }

    // 4) Conversar com ChatGPT
    const chat = await openai.chat.completions.create({
      model: "gpt-4o-mini", // pode trocar se quiser
      messages: [
        { role: "system", content: "Você é um assistente de voz útil e educado. Responda sempre em português do Brasil." },
        { role: "user", content: textoUsuario }
      ],
      temperature: 0.7
    });

    const resposta = chat.choices?.[0]?.message?.content?.trim() || "Certo!";

    // 5) Retornar a resposta final em JSON
    res.json({ text: resposta });
  } catch (err) {
    console.error("Erro em /voice:", err);
    res.status(500).json({ error: "Erro ao processar áudio" });
  } finally {
    // limpar arquivo temporário, se existir
    if (filePathToProcess && fs.existsSync(filePathToProcess)) {
      try { fs.unlinkSync(filePathToProcess); } catch (_) {}
    }
  }
}

/**
 * POST /voice
 * Este "router" aceita tanto multipart quanto raw.
 * - Se for multipart, usamos multer.single("audio")
 * - Se for raw (audio/wav), usamos express.raw só nesta rota
 */
app.post(
  "/voice",
  (req, res, next) => {
    // se for multipart/form-data, passa pelo multer
    if (req.is("multipart/form-data")) {
      return upload.single("audio")(req, res, next);
    }
    // se for áudio cru, ativa parser raw só para este request
    const rawParser = express.raw({
      type: ["audio/wav", "audio/*", "application/octet-stream"],
      limit: "25mb",
    });
    return rawParser(req, res, next);
  },
  handleVoice
);

/**
 * GET /tts?text=...
 * Gera MP3 em pt-BR usando VoiceRSS e faz streaming para o cliente.
 * (Node 18+ tem fetch global)
 */
app.get("/tts", async (req, res) => {
  try {
    const texto = (req.query.text || "").toString();
    if (!texto) return res.status(400).send("Parâmetro 'text' é obrigatório");

    const key = process.env.VOICERSS_KEY; // crie no Render
    if (!key) {
      return res.status(500).send("VOICERSS_KEY não configurada no servidor");
    }

    const ttsUrl = `https://api.voicerss.org/?key=${key}&hl=pt-br&c=MP3&src=${encodeURIComponent(texto)}`;

    const resp = await fetch(ttsUrl);
    if (!resp.ok) {
      const msg = await resp.text().catch(() => "");
      return res.status(502).send(`Falha no TTS: ${resp.status} ${msg}`);
    }

    // streama o mp3 para o cliente
    res.setHeader("Content-Type", "audio/mpeg");
    res.setHeader("Cache-Control", "no-store");

    // Pipe do body (ReadableStream) para a resposta
    if (resp.body.pipe) {
      resp.body.pipe(res);
    } else {
      const arrayBuf = await resp.arrayBuffer();
      res.end(Buffer.from(arrayBuf));
    }
  } catch (err) {
    console.error("Erro em /tts:", err);
    res.status(500).send("Erro ao gerar TTS");
  }
});

// ===== WebSocket (opcional para debug) =====
const server = app.listen(PORT, () => {
  console.log(`Servidor rodando na porta ${PORT}`);
});
const wss = new WebSocketServer({ server });

wss.on("connection", (ws) => {
  console.log("ESP32 conectado ✅");
  ws.on("message", (message) => {
    console.log("Mensagem do ESP32:", message.toString());
    ws.send("Servidor recebeu sua mensagem!");
  });
  ws.on("close", () => console.log("ESP32 desconectado ❌"));
});

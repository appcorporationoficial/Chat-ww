const stickerRouter = require('./sticker/converter')
const animadoRouter = require('./sticker/animadov3')
const stickeraudio = require('./sticker/stickeraudio')

const WebSocket = require("ws");
const express = require("express");
const fs = require("fs");
const path = require("path");
const cors = require("cors"); 
const http = require("http"); 
const combinar = require('./sticker/combinar') 

// Importar pchat.js
const { initPrivate } = require("./privateChat"); 

const app = express();
const PORT = process.env.PORT || 3000;

const server = http.createServer(app); 

// Middleware
app.use(cors()); // Permite que HTML externo pueda usar la API
app.use(express.json());
app.use(express.static("public")); // Si quieres servir chat.html desde Replit 
app.use('/sticker', stickerRouter)
app.use('/textoanimado', animadoRouter) 

app.use('/combinar', combinar)
app.use('/stickeraudio', stickeraudio) 

// ----------------------
// 🔹 Crear WebSockets sin asignar path al constructor
// ----------------------
const wss = new WebSocket.Server({ noServer: true });
const wssPrivado = new WebSocket.Server({ noServer: true });

// ----------------------
// 🔹 Manejar upgrade de conexión
// ----------------------
server.on("upgrade", (request, socket, head) => {
  if (request.url === "/ws-global") {
    wss.handleUpgrade(request, socket, head, (ws) => {
      wss.emit("connection", ws, request);
    });
  } else if (request.url === "/ws-privado") {
    wssPrivado.handleUpgrade(request, socket, head, (ws) => {
      wssPrivado.emit("connection", ws, request);
    });
  } else {
    socket.destroy();
  }
}); 

// ----------------------
// 🔹 WebSocket privado (pchats)
initPrivate(wssPrivado); // /ws-privado 

// ----------------------
// 🔹 Chat Global (WebSocket)
// ---------------------- 

let lastMessages = []; // { user, text }
let clients = {}; // { id: { ws, username } }

wss.on("connection", (ws) => {
  const id = Date.now() + "-" + Math.floor(Math.random() * 10000);
  ws.id = id;

  console.log("🟢 Nuevo usuario conectado");

  // Enviar últimos 5 mensajes
  lastMessages.slice(-5).forEach(msg => {
    ws.send(JSON.stringify(msg));
  });

  ws.on("message", (msg) => {
    try {
      const data = JSON.parse(msg);
      const username = data.user || "Invitado" + Math.floor(Math.random() * 10000);

      // Guardar cliente
      clients[id] = { ws, username };

      // Guardar mensaje en historial
      lastMessages.push({ user: username, text: data.text });
      if (lastMessages.length > 50) lastMessages.shift(); // Limitar a últimos 50

      // Reenviar mensaje a todos
      wss.clients.forEach(client => {
        if (client.readyState === WebSocket.OPEN) {
          client.send(JSON.stringify({ user: username, text: data.text }));
        }
      });
    } catch (error) {
      console.error("Error procesando mensaje:", error);
    }
  });

  ws.on("close", () => {
    delete clients[ws.id];
    console.log("🔴 Usuario desconectado");
  });
}); 

// ----------------------
// 🔹 Citas (REST API)
// ----------------------
const citasFile = path.join(__dirname, "citas.json");

// Obtener todas las solicitudes de cita
app.get("/citas", (req, res) => {
  let citas = [];
  if (fs.existsSync(citasFile)) {
    citas = JSON.parse(fs.readFileSync(citasFile, "utf-8"));
  }
  res.json(citas);
});

// Agregar nueva solicitud de cita
app.post("/citas", (req, res) => {
  const { username, edad, intereses, name } = req.body;
  if (!username) return res.status(400).json({ error: "Falta username" });

  let citas = [];
  if (fs.existsSync(citasFile)) {
    citas = JSON.parse(fs.readFileSync(citasFile, "utf-8"));
  }

  // Evitar duplicados por username
  if (citas.find(c => c.username === username)) {
    return res.status(400).json({ error: "Usuario ya registrado" });
  }

  const nuevaCita = { username, edad: edad || "", intereses: intereses || "", name: name || "", fecha: new Date() };
  citas.push(nuevaCita);

  fs.writeFileSync(citasFile, JSON.stringify(citas, null, 2));
  res.json({ success: true, cita: nuevaCita });
}); 

// Eliminar usuario por username
app.delete("/citas/:username", (req, res) => {
  const username = req.params.username;

  if (!fs.existsSync(citasFile)) {
    return res.status(404).json({ error: "No hay citas registradas" });
  }

  let citas = JSON.parse(fs.readFileSync(citasFile, "utf-8"));

  const nuevaLista = citas.filter(c => c.username !== username);

  if (citas.length === nuevaLista.length) {
    return res.status(404).json({ error: "Usuario no encontrado" });
  }

  fs.writeFileSync(citasFile, JSON.stringify(nuevaLista, null, 2));
  res.json({ success: true, message: `Usuario ${username} eliminado` });
}); 

// Verificar si un usuario existe
app.get("/citas/:username", (req, res) => {
  const username = req.params.username;

  if (!fs.existsSync(citasFile)) {
    return res.status(404).json({ exists: false });
  }

  const citas = JSON.parse(fs.readFileSync(citasFile, "utf-8"));
  const usuario = citas.find(c => c.username === username);

  if (usuario) {
    res.json({ exists: true, usuario });
  } else {
    res.json({ exists: false });
  }
}); 

// ----------------------
// 🔹 Levantar server
// ----------------------
server.listen(PORT, () => {
  console.log(`🚀 Servidor corriendo en Render en puerto ${PORT}`);
});

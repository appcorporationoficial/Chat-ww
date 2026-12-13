
const express = require('express')
const { spawn } = require('child_process')
const fs = require('fs').promises
const fsSync = require('fs')
const os = require('os')
const path = require('path')

const router = express.Router()

const WIDTH = 512
const HEIGHT = 512
const EMOJI_DIR = path.join(__dirname, 'emojis')

const segmentador = new Intl.Segmenter('es', {
  granularity: 'grapheme'
})

// ======================================================
// DETECTAR EMOJIS
// ======================================================

function esEmoji(texto) {
  return /[\p{Extended_Pictographic}\p{Regional_Indicator}]/u.test(texto)
}

function obtenerEmoji(texto) {
  const codigo = Array.from(texto)
    .map(c => c.codePointAt(0).toString(16))
    .filter(c => c !== 'fe0f')
    .join('-')

  const archivo = path.join(EMOJI_DIR, `${codigo}.png`)

  return fsSync.existsSync(archivo) ? archivo : null
}

// ======================================================
// EXTRAER EMOJIS
// ======================================================

function extraerEmojis(texto) {
  const emojis = []

  for (const elemento of segmentador.segment(texto)) {
    const caracter = elemento.segment

    if (!esEmoji(caracter)) continue

    const archivo = obtenerEmoji(caracter)

    if (archivo) {
      emojis.push({
        texto: caracter,
        archivo
      })
    }
  }

  return emojis
}

// ======================================================
// POSICIONES DE LOS EMOJIS
// ======================================================

function obtenerPosiciones(cantidad) {
  const posiciones = {
    2: [
      { x: 55, y: 75, size: 340 },
      { x: 190, y: 185, size: 275 }
    ],

    3: [
      { x: 30, y: 35, size: 270 },
      { x: 215, y: 35, size: 270 },
      { x: 120, y: 225, size: 270 }
    ],

    4: [
      { x: 15, y: 15, size: 265 },
      { x: 235, y: 15, size: 265 },
      { x: 15, y: 235, size: 265 },
      { x: 235, y: 235, size: 265 }
    ]
  }

  return posiciones[cantidad]
}

// ======================================================
// EJECUTAR FFMPEG
// ======================================================

function runFFmpeg(args) {
  return new Promise((resolve, reject) => {
    const proc = spawn('ffmpeg', args, {
      stdio: ['ignore', 'ignore', 'pipe']
    })

    let stderr = ''

    proc.stderr.on('data', data => {
      stderr += data.toString()
      stderr = stderr.slice(-10000)
    })

    proc.on('error', reject)

    proc.on('close', code => {
      if (code === 0) {
        resolve()
      } else {
        reject(new Error(stderr || 'Error de FFmpeg.'))
      }
    })
  })
}

// ======================================================
// GENERAR COMBINACIÓN
// ======================================================

async function combinarEmojis(emojis) {
  if (!fsSync.existsSync(EMOJI_DIR)) {
    throw new Error('No se encontró la carpeta emojis.')
  }

  const posiciones = obtenerPosiciones(emojis.length)

  if (!posiciones) {
    throw new Error('Solo puedes combinar entre 2 y 4 emojis.')
  }

  const dir = await fs.mkdtemp(
    path.join(os.tmpdir(), 'chucho-emojimix-')
  )

  try {
    const output = path.join(dir, 'combinacion.webp')

    const argumentos = [
      '-hide_banner',
      '-loglevel', 'error',
      '-y',
      '-f', 'lavfi',
      '-i',
      `color=c=black@0.0:s=${WIDTH}x${HEIGHT}:r=1:d=1,format=rgba`
    ]

    // Añadir imágenes Twemoji
    for (const emoji of emojis) {
      argumentos.push('-i', emoji.archivo)
    }

    const filtros = []
    let etiquetaActual = 'base'

    // Superponer los emojis
    for (let i = 0; i < emojis.length; i++) {
      const posicion = posiciones[i]

      const entrada = i + 1
      const etiquetaEmoji = `emoji${i}`
      const siguiente = `resultado${i}`

      filtros.push(
        `[${entrada}:v]` +
        `scale=${posicion.size}:${posicion.size}:` +
        `force_original_aspect_ratio=contain,` +
        `format=rgba[${etiquetaEmoji}]`
      )

      filtros.push(
        `[${etiquetaActual}][${etiquetaEmoji}]` +
        `overlay=${posicion.x}:${posicion.y}:format=auto` +
        `[${siguiente}]`
      )

      etiquetaActual = siguiente
    }

    await runFFmpeg([
      ...argumentos,
      '-filter_complex',
      filtros.join(';'),
      '-map',
      `[${etiquetaActual}]`,
      '-frames:v', '1',
      '-c:v', 'libwebp',
      '-lossless', '1',
      '-compression_level', '4',
      '-pix_fmt', 'yuva420p',
      output
    ])

    return await fs.readFile(output)

  } finally {
    await fs.rm(dir, {
      recursive: true,
      force: true
    }).catch(() => {})
  }
}

// ======================================================
// GET /combinar?emoji=😀+😂
// ======================================================

router.get('/', async (req, res) => {
  try {
    const texto = req.query.emoji

    if (typeof texto !== 'string' || !texto.trim()) {
      return res.status(400).json({
        error: 'Debes proporcionar los emojis.'
      })
    }

    const emojis = extraerEmojis(texto)

    if (emojis.length < 2 || emojis.length > 4) {
      return res.status(400).json({
        error: 'Debes proporcionar entre 2 y 4 emojis compatibles.'
      })
    }

    const imagen = await combinarEmojis(emojis)

    res.set({
      'Content-Type': 'image/webp',
      'Content-Length': imagen.length,
      'Content-Disposition': 'inline; filename="combinacion.webp"',
      'Cache-Control': 'no-store'
    })

    res.send(imagen)

  } catch (error) {
    console.error('[EMOJIMIX]', error)

    res.status(500).json({
      error: error.message || 'Error al combinar emojis.'
    })
  }
})

module.exports = router


const express = require('express')
const { spawn } = require('child_process')
const fs = require('fs').promises
const os = require('os')
const path = require('path')

const router = express.Router()

// ======================================================
// CONFIGURACIÓN
// ======================================================

const TOKEN = process.env.STICKER_API_TOKEN || 'wow'

const MAX_SECONDS = 10
const MAX_SIZE = '30mb'
const MAX_WEBP_BYTES = 500 * 1024

// ======================================================
// AUTENTICACIÓN
// ======================================================

function authenticate(req, res, next) {
  const token =
    req.headers['x-api-key'] ||
    req.headers.authorization?.replace(/^Bearer\s+/i, '')

  if (!token || token !== TOKEN) {
    return res.status(401).json({
      error: 'Token inválido.'
    })
  }

  next()
}

// ======================================================
// EJECUTAR PROCESOS
// ======================================================

function runCommand(command, args, timeout = 120000) {
  return new Promise((resolve, reject) => {
    const proc = spawn(command, args, {
      stdio: ['ignore', 'pipe', 'pipe']
    })

    let stdout = ''
    let stderr = ''
    let finished = false

    const finish = (fn, value) => {
      if (finished) return

      finished = true
      clearTimeout(timer)

      fn(value)
    }

    const timer = setTimeout(() => {
      proc.kill('SIGKILL')

      finish(
        reject,
        new Error('Tiempo de procesamiento agotado.')
      )
    }, timeout)

    proc.stdout.on('data', data => {
      stdout += data.toString()
      stdout = stdout.slice(-10000)
    })

    proc.stderr.on('data', data => {
      stderr += data.toString()
      stderr = stderr.slice(-10000)
    })

    proc.on('error', error => {
      finish(reject, error)
    })

    proc.on('close', code => {
      if (code === 0) {
        finish(resolve, {
          stdout,
          stderr
        })
      } else {
        finish(
          reject,
          new Error(stderr || `Proceso terminado con código ${code}.`)
        )
      }
    })
  })
}

function runFFmpeg(args, timeout = 120000) {
  return runCommand('ffmpeg', [
    '-hide_banner',
    '-loglevel', 'error',
    ...args
  ], timeout)
}

function runFFprobe(args, timeout = 60000) {
  return runCommand('ffprobe', [
    '-v', 'error',
    ...args
  ], timeout)
}

// ======================================================
// DIRECTORIOS TEMPORALES
// ======================================================

async function crearDirectorio() {
  return fs.mkdtemp(
    path.join(os.tmpdir(), 'chuchobot-stickeraudio-')
  )
}

async function eliminarDirectorio(dir) {
  await fs.rm(dir, {
    recursive: true,
    force: true
  }).catch(() => {})
}

// ======================================================
// COMPROBAR SI UN VIDEO TIENE AUDIO REAL
// ======================================================

async function checkAudio(buffer) {
  const dir = await crearDirectorio()

  const input = path.join(dir, 'video.mp4')

  try {
    await fs.writeFile(input, buffer)

    // 1. COMPROBAR EXISTENCIA DE PISTA DE AUDIO

    const probe = await runFFprobe([
      '-select_streams', 'a',
      '-show_entries', 'stream=index',
      '-of', 'csv=p=0',
      input
    ])

    if (!String(probe.stdout).trim()) {
      return false
    }

    // 2. COMPROBAR SI TIENE SONIDO REAL

    const result = await runFFmpeg([
      '-i', input,
      '-t', String(MAX_SECONDS),
      '-vn',
      '-af', 'volumedetect',
      '-f', 'null',
      '-'
    ], 60000)

    const match = /max_volume:\s*(-?[\d.]+|-inf)\s*dB/i
      .exec(result.stderr)

    if (!match) {
      return false
    }

    const volumen = match[1] === '-inf'
      ? -999
      : Number(match[1])

    return volumen > -50

  } finally {
    await eliminarDirectorio(dir)
  }
}

// ======================================================
// CONVERTIR VIDEO A WEBP ANIMADO
// ======================================================

async function convertSticker(buffer) {
  const dir = await crearDirectorio()

  const input = path.join(dir, 'video.mp4')
  const output = path.join(dir, 'sticker.webp')

  try {
    await fs.writeFile(input, buffer)

    const filtro = [
      'scale=512:512:force_original_aspect_ratio=increase:flags=fast_bilinear',
      'crop=512:512',
      'setsar=1',
      'format=rgba',
      'fps=8'
    ].join(',')

    let animado = false

    // 1. INTENTAR WEBP ANIMADO

    try {
      await runFFmpeg([
        '-y',
        '-threads', '2',
        '-i', input,

        '-t', String(MAX_SECONDS),

        '-vf', filtro,

        '-an',

        '-c:v', 'libwebp',
        '-lossless', '0',
        '-q:v', '40',
        '-preset', 'default',
        '-compression_level', '3',

        '-loop', '0',

        output
      ], 180000)

      const stat = await fs.stat(output)

      if (stat.size > 0) {
        animado = true

        console.log(
          `[stickeraudio] WebP animado: ${(stat.size / 1024).toFixed(1)} KB`
        )
      }

    } catch (error) {
      console.log(
        '[stickeraudio] Falló el WebP animado:',
        error.message
      )
    }

    // 2. RESPALDO ESTÁTICO

    if (!animado) {
      await fs.rm(output, {
        force: true
      }).catch(() => {})

      const filtroEstatico = filtro
        .replace(',fps=8', '')

      await runFFmpeg([
        '-y',
        '-threads', '2',
        '-i', input,

        '-vf', filtroEstatico,
        '-frames:v', '1',

        '-c:v', 'libwebp',
        '-lossless', '0',
        '-q:v', '50',
        '-preset', 'default',
        '-compression_level', '3',

        output
      ], 120000)

      console.log(
        '[stickeraudio] Se utilizó WebP estático.'
      )
    }

    const result = await fs.readFile(output)

    if (!result.length) {
      throw new Error('El WebP generado está vacío.')
    }

    if (result.length > MAX_WEBP_BYTES) {
      console.log(
        `[stickeraudio] Advertencia: WebP supera 500 KB (${(result.length / 1024).toFixed(1)} KB)`
      )
    }

    return {
      webp: result,
      animado
    }

  } finally {
    await eliminarDirectorio(dir)
  }
}

// ======================================================
// CONVERTIR VIDEO A OGG OPUS
// ======================================================

async function convertAudio(buffer) {
  const dir = await crearDirectorio()

  const input = path.join(dir, 'video.mp4')
  const output = path.join(dir, 'audio.ogg')

  try {
    await fs.writeFile(input, buffer)

    // CONVERSIÓN

    await runFFmpeg([
      '-y',
      '-threads', '2',

      '-fflags', '+genpts',

      '-i', input,

      '-map', '0:a:0',

      '-vn',
      '-sn',
      '-dn',

      '-t', String(MAX_SECONDS),

      '-af', 'aresample=async=1:first_pts=0',

      '-c:a', 'libopus',
      '-application', 'voip',
      '-ac', '1',
      '-ar', '48000',
      '-b:a', '48k',

      '-f', 'ogg',

      output
    ], 120000)

    // OBTENER DURACIÓN

    const probe = await runFFprobe([
      '-show_entries', 'format=duration',
      '-of', 'csv=p=0',
      output
    ])

    const duracion = Number(probe.stdout)

    if (!Number.isFinite(duracion) || duracion <= 0) {
      throw new Error('No se pudo determinar la duración del audio.')
    }

    const segundos = Math.max(
      1,
      Math.min(MAX_SECONDS, Math.ceil(duracion))
    )

    const audio = await fs.readFile(output)

    if (!audio.length) {
      throw new Error('El audio generado está vacío.')
    }

    return {
      audio,
      segundos
    }

  } finally {
    await eliminarDirectorio(dir)
  }
}

// ======================================================
// RECIBIR ARCHIVOS BINARIOS
// ======================================================

const recibirArchivo = express.raw({
  type: 'application/octet-stream',
  limit: MAX_SIZE
})

function validarArchivo(req, res) {
  if (!Buffer.isBuffer(req.body) || !req.body.length) {
    res.status(400).json({
      error: 'No se recibió ningún archivo.'
    })

    return false
  }

  return true
}

// ======================================================
// POST /check-audio
// ======================================================

router.post(
  '/check-audio',
  authenticate,
  recibirArchivo,
  async (req, res) => {
    try {
      if (!validarArchivo(req, res)) return

      const tieneAudio = await checkAudio(req.body)

      res.set('Cache-Control', 'no-store')

      res.json({
        hasAudio: tieneAudio
      })

    } catch (error) {
      console.error('[STICKERAUDIO:CHECK]', error)

      res.status(500).json({
        error: 'No se pudo comprobar el audio del video.'
      })
    }
  }
)

// ======================================================
// POST /convert-sticker
// ======================================================

router.post(
  '/convert-sticker',
  authenticate,
  recibirArchivo,
  async (req, res) => {
    try {
      if (!validarArchivo(req, res)) return

      if (req.headers['x-media-type'] !== 'video') {
        return res.status(400).json({
          error: 'Solamente se aceptan videos.'
        })
      }

      const result = await convertSticker(req.body)

      res.set({
        'Content-Type': 'image/webp',
        'Content-Length': result.webp.length,
        'Content-Disposition': 'attachment; filename="sticker.webp"',
        'X-Animated': String(result.animado),
        'Cache-Control': 'no-store'
      })

      res.send(result.webp)

    } catch (error) {
      console.error('[STICKERAUDIO:STICKER]', error)

      res.status(500).json({
        error: 'No se pudo convertir el video a WebP.'
      })
    }
  }
)

// ======================================================
// POST /convert-audio
// ======================================================

router.post(
  '/convert-audio',
  authenticate,
  recibirArchivo,
  async (req, res) => {
    try {
      if (!validarArchivo(req, res)) return

      if (req.headers['x-media-type'] !== 'video') {
        return res.status(400).json({
          error: 'Se necesita un video como entrada.'
        })
      }

      const result = await convertAudio(req.body)

      res.set({
        'Content-Type': 'audio/ogg',
        'Content-Length': result.audio.length,
        'Content-Disposition': 'attachment; filename="audio.ogg"',
        'X-Duration': String(result.segundos),
        'Cache-Control': 'no-store'
      })

      res.send(result.audio)

    } catch (error) {
      console.error('[STICKERAUDIO:AUDIO]', error)

      res.status(500).json({
        error: 'No se pudo extraer o convertir el audio.'
      })
    }
  }
)

// ======================================================
// GET /status
// ======================================================

router.get(
  '/status',
  authenticate,
  async (req, res) => {
    try {
      const [ffmpeg, ffprobe] = await Promise.all([
        runCommand('ffmpeg', ['-version'], 10000),
        runCommand('ffprobe', ['-version'], 10000)
      ])

      res.json({
        success: true,
        ffmpeg: true,
        ffprobe: true,
        formats: {
          video: 'WebP',
          audio: 'OGG Opus'
        },
        settings: {
          width: 512,
          height: 512,
          fps: 8,
          maxSeconds: MAX_SECONDS,
          audioChannels: 1,
          audioSampleRate: 48000,
          audioBitrate: '48k'
        }
      })

    } catch (error) {
      console.error('[STICKERAUDIO:STATUS]', error)

      res.status(503).json({
        success: false,
        ffmpeg: false,
        ffprobe: false,
        error: 'FFmpeg o FFprobe no están disponibles.'
      })
    }
  }
)

module.exports = router

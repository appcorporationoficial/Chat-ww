
const express = require('express')
const { spawn } = require('child_process')
const fs = require('fs').promises
const os = require('os')
const path = require('path')

const router = express.Router()

const DURACION = 2
const WIDTH = 720
const HEIGHT = 720
const FPS = 30

// ======================================================
// EJECUTAR FFMPEG
// ======================================================

function runFFmpeg(args) {
  return new Promise((resolve, reject) => {

    const proc = spawn('ffmpeg', args, {
      stdio: ['ignore', 'ignore', 'pipe']
    })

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
      finish(reject, new Error('Tiempo de generación agotado.'))
    }, 120000)

    proc.stderr.on('data', data => {
      stderr += data.toString()
      stderr = stderr.slice(-10000)
    })

    proc.on('error', error => finish(reject, error))

    proc.on('close', code => {
      if (code === 0) {
        finish(resolve)
      } else {
        finish(reject, new Error(stderr || 'Error de FFmpeg.'))
      }
    })

  })
}

// ======================================================
// GENERAR ANIMACIÓN
// ======================================================

async function crearAnimacion(textos) {

  const escenas = textos
    .map(t => t.trim())
    .filter(Boolean)

  if (!escenas.length) {
    throw new Error('No se proporcionó ningún texto.')
  }

  if (escenas.length > 30) {
    throw new Error('Máximo 30 escenas permitidas.')
  }

  const fonts = [
    '/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf',
    '/usr/share/fonts/truetype/liberation2/LiberationSans-Regular.ttf',
    '/usr/share/fonts/TTF/DejaVuSans.ttf',
    '/system/fonts/Roboto-Regular.ttf'
  ]

  const font = fonts.find(f => require('fs').existsSync(f))

  if (!font) {
    throw new Error('No se encontró una fuente compatible.')
  }

  const dir = await fs.mkdtemp(
    path.join(os.tmpdir(), 'chucho-animado-')
  )

  try {

    const output = path.join(dir, 'animacion.mp4')
    const filtros = []

    const escape = value => value
      .replace(/\\/g, '\\\\\\\\')
      .replace(/:/g, '\\:')
      .replace(/'/g, "\\'")
      .replace(/,/g, '\\,')
      .replace(/\[/g, '\\[')
      .replace(/\]/g, '\\]')

    for (let i = 0; i < escenas.length; i++) {

      const archivo = path.join(dir, `texto-${i}.txt`)

      await fs.writeFile(archivo, escenas[i], 'utf8')

      const inicio = i * DURACION
      const fin = inicio + DURACION

      filtros.push(
        `drawtext=fontfile='${escape(font)}':` +
        `textfile='${escape(archivo)}':` +
        `expansion=none:` +
        `fontcolor=black:` +
        `fontsize=48:` +
        `x=(w-text_w)/2:` +
        `y=(h-text_h)/2:` +
        `fix_bounds=1:` +
        `enable='gte(t,${inicio})*lt(t,${fin})'`
      )
    }

    await runFFmpeg([
      '-hide_banner',
      '-loglevel', 'error',
      '-y',
      '-f', 'lavfi',
      '-i',
      `color=c=white:s=${WIDTH}x${HEIGHT}:r=${FPS}:d=${escenas.length * DURACION}`,
      '-vf', filtros.join(','),
      '-an',
      '-c:v', 'libx264',
      '-preset', 'ultrafast',
      '-crf', '23',
      '-pix_fmt', 'yuv420p',
      '-movflags', '+faststart',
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
// GET /textoanimado/:texto
// ======================================================


router.get(/.*/, async (req, res) => {

  try {

    // Obtener todos los segmentos de la URL
    const partes = req.path
      .split('/')
      .filter(Boolean)

    // Decodificar cada texto individualmente
    const textos = partes.map(texto => decodeURIComponent(texto))

    if (!textos.length || !textos.some(t => t.trim())) {
      return res.status(400).json({
        error: 'Debes proporcionar un texto.'
      })
    }

    // Generar animación
    const video = await crearAnimacion(textos)

    res.set({
      'Content-Type': 'video/mp4',
      'Content-Length': video.length,
      'Content-Disposition': 'inline; filename="animacion.mp4"',
      'Cache-Control': 'no-store'
    })

    res.send(video)

  } catch (error) {

    console.error('[ANIMADO]', error)

    res.status(500).json({
      error: error.message || 'Error al generar animación.'
    })

  }

}) 

module.exports = router
    

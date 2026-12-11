
const express = require('express')
const { spawn } = require('child_process')
const fs = require('fs').promises
const fsSync = require('fs')
const os = require('os')
const path = require('path')

const router = express.Router()

const DURACION = 2
const WIDTH = 720
const HEIGHT = 720
const FPS = 30

const FONT_PATH = path.join(__dirname, 'TabarraPro.ttf') 

// ======================================================
// CONFIGURACIÓN DEL TEXTO
// ======================================================

const MARGEN_X = 65
const MARGEN_Y = 65
const TAMANO_MAXIMO = 64
const TAMANO_MINIMO = 16
const ESPACIADO_LINEAS = 1.25

// Estimar el ancho de cada carácter
function medirTexto(texto, fontSize) {
  let ancho = 0

  for (const caracter of Array.from(texto)) {
    if (/\s/.test(caracter)) {
      ancho += fontSize * 0.32
    } else if (/[ilíI.,:;'!|]/.test(caracter)) {
      ancho += fontSize * 0.28
    } else if (/[MWÁÉÍÓÚÑ@%&]/.test(caracter)) {
      ancho += fontSize * 0.85
    } else if (/[A-Z0-9]/.test(caracter)) {
      ancho += fontSize * 0.64
    } else if (caracter.codePointAt(0) > 255) {
      ancho += fontSize * 1
    } else {
      ancho += fontSize * 0.55
    }
  }

  return ancho
}

// ======================================================
// ADAPTAR TEXTO AL ANCHO DE LA PANTALLA
// ======================================================

function dividirLinea(texto, fontSize, anchoMaximo) {
  const palabras = texto.split(/\s+/).filter(Boolean)
  const lineas = []
  let linea = ''

  for (const palabra of palabras) {
    const prueba = linea ? `${linea} ${palabra}` : palabra

    if (medirTexto(prueba, fontSize) <= anchoMaximo) {
      linea = prueba
      continue
    }

    if (linea) {
      lineas.push(linea)
      linea = ''
    }

    // Dividir palabras demasiado largas
    let fragmento = ''

    for (const caracter of Array.from(palabra)) {
      const pruebaFragmento = fragmento + caracter

      if (
        fragmento &&
        medirTexto(pruebaFragmento, fontSize) > anchoMaximo
      ) {
        lineas.push(fragmento)
        fragmento = caracter
      } else {
        fragmento = pruebaFragmento
      }
    }

    linea = fragmento
  }

  if (linea) {
    lineas.push(linea)
  }

  return lineas.length ? lineas : ['']
}

// ======================================================
// AUTO AJUSTE DE TAMAÑO Y ALTURA
// ======================================================

function adaptarTexto(texto) {
  const anchoMaximo = WIDTH - MARGEN_X * 2
  const altoMaximo = HEIGHT - MARGEN_Y * 2

  const originales = texto
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .split('\n')

  for (
    let fontSize = TAMANO_MAXIMO;
    fontSize >= TAMANO_MINIMO;
    fontSize -= 2
  ) {
    const lineas = []

    for (const original of originales) {
      const linea = original.trim()

      // Conservar saltos de línea vacíos
      if (!linea) {
        lineas.push('')
        continue
      }

      lineas.push(
        ...dividirLinea(linea, fontSize, anchoMaximo)
      )
    }

    const altoLinea = fontSize * ESPACIADO_LINEAS
    const altoTotal = lineas.length * altoLinea

    const anchoCorrecto = lineas.every(
      linea => medirTexto(linea, fontSize) <= anchoMaximo
    )

    if (anchoCorrecto && altoTotal <= altoMaximo) {
      return {
        texto: lineas.join('\n'),
        fontSize
      }
    }
  }

  // Último recurso para textos extremadamente largos
  const lineas = []

  for (const original of originales) {
    if (!original.trim()) {
      lineas.push('')
    } else {
      lineas.push(
        ...dividirLinea(original.trim(), TAMANO_MINIMO, anchoMaximo)
      )
    }
  }

  return {
    texto: lineas.join('\n'),
    fontSize: TAMANO_MINIMO
  }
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
  const escenas = textos.filter(t => t.trim())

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

  const font = fonts.find(f => fsSync.existsSync(f))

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

      // Ajustar automáticamente cada escena
      const ajustado = adaptarTexto(escenas[i])

      await fs.writeFile(
        archivo,
        ajustado.texto,
        'utf8'
      )

      const inicio = i * DURACION
      const fin = inicio + DURACION

      filtros.push(
        `drawtext=fontfile='${escape(font)}':` +
        `textfile='${escape(archivo)}':` +
        `expansion=none:` +
        `fontcolor=black:` +
        `fontsize=${ajustado.fontSize}:` +
        `line_spacing=${Math.round(ajustado.fontSize * 0.25)}:` +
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
// GET /textoanimado?texto=
// ======================================================

router.get(/.*/, async (req, res) => {
  try {
    let textos

    // Aceptar texto mediante parámetro ?texto=
    if (typeof req.query.texto === 'string') {
      textos = req.query.texto
        .replace(/\r\n/g, '\n')
        .replace(/\r/g, '\n')
        .split('\n')
    } else {
      // Compatibilidad con la ruta anterior por segmentos
      textos = req.path
        .split('/')
        .filter(Boolean)
        .map(texto => decodeURIComponent(texto))
    }

    if (!textos.length || !textos.some(t => t.trim())) {
      return res.status(400).json({
        error: 'Debes proporcionar un texto.'
      })
    }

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
               

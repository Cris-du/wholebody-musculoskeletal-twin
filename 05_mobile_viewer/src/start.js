import './base.css'
import { mount } from './mobile.js'

async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text)
    return true
  } catch {
    return false // The workbench offers a selectable text area.
  }
}

const lifecycle = new AbortController()
const app = mount({
  root: document.getElementById('app'),
  signal: lifecycle.signal,
  copyText
})
document.addEventListener('visibilitychange', () => {
  if (document.hidden) app.pause()
  else app.resume()
}, {signal: lifecycle.signal})
window.addEventListener('pagehide', e => {
  if (e.persisted) return
  lifecycle.abort()
  app.dispose()
})

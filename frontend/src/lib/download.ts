/**
 * Browser download and print helpers shared by the school workspace and the
 * public printer portal.
 *
 * Keeping these together means both flows open a print tab at the right moment
 * (inside the click gesture) and revoke object URLs consistently.
 */

/** Saves a Blob through a temporary anchor without navigating the current page. */
export function downloadBlob(blob: Blob, fileName: string): void {
  const url = URL.createObjectURL(blob)
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = fileName
  document.body.appendChild(anchor)
  anchor.click()
  anchor.remove()
  URL.revokeObjectURL(url)
}

/**
 * Opens a blank tab synchronously inside the user's click so the browser keeps
 * its popup allowance. The PDF is fetched afterwards and loaded into that tab.
 */
export function openPrintWindow(): Window | null {
  const opened = window.open('', '_blank')
  if (opened) {
    try {
      opened.opener = null
    } catch {
      // Cross-origin windows may reject the assignment; the tab still opened.
    }
  }
  return opened
}

/**
 * Loads a Blob into a print tab. When `target` is supplied it was already
 * opened by the click gesture; otherwise a fresh tab is attempted here.
 *
 * Returns false when the browser blocked the popup.
 */
export function openBlobForPrint(
  blob: Blob,
  target?: Window | null,
): boolean {
  const url = URL.createObjectURL(blob)
  const opened = target ?? window.open(url, '_blank')

  if (opened !== null && target) {
    opened.location.href = url
  }

  if (opened) {
    try {
      opened.opener = null
    } catch {
      // Cross-origin windows may reject the assignment; the tab still opened.
    }
  }

  // Revoke after the new tab has had a chance to load the document.
  window.setTimeout(() => URL.revokeObjectURL(url), 60_000)
  return opened !== null
}

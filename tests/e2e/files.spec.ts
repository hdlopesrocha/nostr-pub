import { readFile } from 'node:fs/promises'
import { expect, test, type Download, type Page } from '@playwright/test'
import {
  createRoom,
  expectChat,
  expectGuestConnected,
  newClient,
  openJoinAndSubmit,
  relayEvents,
  resetRelay,
  sendChat,
} from './helpers'

async function readDownload(download: Download): Promise<Buffer> {
  const filePath = await download.path()
  if (!filePath) throw new Error('download has no path')
  return await readFile(filePath)
}

function item(page: Page, name: string) {
  return page.locator(`.fx-item[data-name="${name}"]`)
}

async function openFolder(page: Page, name: string): Promise<void> {
  await item(page, name).locator('.fx-main').click()
}

test.describe('file sharing over the data channel', () => {
  test('host file manager: folders, upload, rename, move, share, delete; persisted in localStorage; guests list and download on request', async ({
    browser,
    request,
  }) => {
    test.setTimeout(200_000)
    await resetRelay(request)
    const host = await newClient(browser)
    const guest1 = await newClient(browser)
    const guest2 = await newClient(browser)
    const downloads1: Download[] = []
    const downloads2: Download[] = []
    guest1.page.on('download', (d) => downloads1.push(d))
    guest2.page.on('download', (d) => downloads2.push(d))

    await createRoom(host.page, { title: 'Files room', slots: 3, hostName: 'Alice' })
    await expect(host.page.locator('[data-testid="host-open-offers"]')).toContainText('3/3', { timeout: 25_000 })
    await openJoinAndSubmit(guest1.page, 'Files room', { name: 'Bob', mic: false, cam: false })
    await expectGuestConnected(guest1.page)
    await openJoinAndSubmit(guest2.page, 'Files room', { name: 'Carol', mic: false, cam: false })
    await expectGuestConnected(guest2.page)
    await expect(host.page.locator('[data-testid="host-peers"]')).toHaveText('2', { timeout: 20_000 })

    // Guests start with an empty shared-files explorer.
    await expect(guest1.page.locator('.files-box')).toContainText('The Pub Host hasn’t shared any files yet')
    await expect(guest1.page.locator('.files-box .count-pill')).toHaveText('0')

    // Host opens the complete folder explorer (modal).
    await host.page.locator('[data-testid="host-files-open"]').click()
    const fm = host.page.locator('.modal')
    await expect(fm.locator('.modal-title')).toHaveText('File manager')
    await expect(fm.locator('.fx-empty')).toContainText('This folder is empty')

    // Create folders Documents / Media in root, then Reports inside Documents.
    await fm.locator('[data-testid="fx-new-folder"]').click()
    await fm.locator('input[placeholder="Folder name"]').fill('Documents')
    await fm.locator('input[placeholder="Folder name"]').press('Enter')
    await expect(item(host.page, 'Documents')).toBeVisible()
    await fm.locator('[data-testid="fx-new-folder"]').click()
    await fm.locator('input[placeholder="Folder name"]').fill('Media')
    await fm.locator('input[placeholder="Folder name"]').press('Enter')
    await expect(item(host.page, 'Media')).toBeVisible()
    await openFolder(host.page, 'Documents')
    await expect(fm.locator('.fx-crumbs')).toContainText('Documents')
    await fm.locator('[data-testid="fx-new-folder"]').click()
    await fm.locator('input[placeholder="Folder name"]').fill('Reports')
    await fm.locator('input[placeholder="Folder name"]').press('Enter')
    await expect(item(host.page, 'Reports')).toBeVisible()

    // Guests see folders live (metadata only).
    await expect(guest1.page.locator('.fx-item[data-name="Documents"]')).toBeVisible({ timeout: 15_000 })
    await expect(guest1.page.locator('.fx-item[data-name="Media"]')).toBeVisible()

    // Duplicate folder name is rejected inline (toast) and nothing is created twice.
    await fm.locator('[data-testid="fx-root-crumb"]').click()
    await fm.locator('[data-testid="fx-new-folder"]').click()
    await fm.locator('input[placeholder="Folder name"]').fill('Documents')
    await fm.locator('input[placeholder="Folder name"]').press('Enter')
    await expect(host.page.locator('.toast', { hasText: 'already exists' })).toBeVisible()
    await expect(item(host.page, 'Documents')).toHaveCount(1)

    // Upload two files into root (notes.txt spans many chunks).
    const notesText = Array.from(
      { length: 4000 },
      (_, i) => `line ${i}: the quick brown fox jumps over the lazy dog`,
    ).join('\n')
    const notesBuf = Buffer.from(notesText, 'utf8')
    expect(notesBuf.length).toBeGreaterThan(150_000)
    const blobBuf = Buffer.alloc(40_000)
    for (let i = 0; i < blobBuf.length; i++) blobBuf[i] = (i * 37 + 11) & 0xff
    await fm
      .locator('[data-testid="explorer-file-input"]')
      .setInputFiles([
        { name: 'notes.txt', mimeType: 'text/plain', buffer: notesBuf },
        { name: 'blob.bin', mimeType: 'application/octet-stream', buffer: blobBuf },
      ])
    await expect(item(host.page, 'notes.txt')).toBeVisible()
    await expect(item(host.page, 'blob.bin')).toBeVisible()
    await expect(item(host.page, 'notes.txt')).toContainText('text/plain')

    // Upload a nested report inside Documents / Reports.
    await openFolder(host.page, 'Documents')
    await openFolder(host.page, 'Reports')
    await fm
      .locator('[data-testid="explorer-file-input"]')
      .setInputFiles([
        {
          name: 'report.txt',
          mimeType: 'text/plain',
          buffer: Buffer.from('Quarterly report — final numbers.\n'),
        },
      ])
    await expect(item(host.page, 'report.txt')).toBeVisible()
    await fm.locator('[data-testid="fx-root-crumb"]').click()

    // Move notes.txt into Documents via the move dialog.
    await item(host.page, 'notes.txt').locator('button[aria-label="Move notes.txt"]').click()
    const moveDialog = host.page.locator('.fx-dialog')
    await expect(moveDialog).toBeVisible()
    await moveDialog.locator('[data-testid="fx-move-select"]').selectOption({ label: 'Documents' })
    await moveDialog.locator('[data-testid="fx-move-confirm"]').click()
    await expect(item(host.page, 'notes.txt')).toHaveCount(0)
    await expect(moveDialog).toHaveCount(0)

    // Rename report.txt to "Q4 report.txt".
    await openFolder(host.page, 'Documents')
    await openFolder(host.page, 'Reports')
    await item(host.page, 'report.txt').locator('button[aria-label="Rename report.txt"]').click()
    const renameInput = host.page.locator('input[aria-label="New name"]')
    await expect(renameInput).toHaveValue('report.txt')
    await renameInput.fill('Q4 report.txt')
    await renameInput.press('Enter')
    await expect(item(host.page, 'Q4 report.txt')).toBeVisible()
    await fm.locator('[data-testid="fx-root-crumb"]').click()

    // Everything is persisted in localStorage: tree + base64 blobs.
    const storageInfo = await host.page.evaluate(() => {
      const tree = JSON.parse(localStorage.getItem('nw.v1.fs.tree') || 'null') as { nodes: { name: string }[] }
      return {
        names: tree.nodes.map((n) => n.name).sort(),
        blobs: Object.keys(localStorage).filter((k) => k.startsWith('nw.v1.fs.blob.')).length,
      }
    })
    expect(storageInfo.names).toEqual(['Documents', 'Media', 'Q4 report.txt', 'Reports', 'blob.bin', 'notes.txt'])
    expect(storageInfo.blobs).toBe(3)

    // Guest 1 browses the shared tree: folders, nested files, moved/renamed items.
    await expect(item(guest1.page, 'blob.bin')).toBeVisible({ timeout: 20_000 })
    await expect(guest1.page.locator('.fx-item[data-name="notes.txt"]')).toHaveCount(0) // moved into Documents
    await expect(guest1.page.locator('.files-box .count-pill')).toHaveText('3')
    await expect(guest1.page.locator('.files-box')).not.toContainText('Q4 report.txt')
    await openFolder(guest1.page, 'Documents')
    await expect(item(guest1.page, 'notes.txt')).toBeVisible()
    await expect(item(guest1.page, 'Reports')).toBeVisible()
    await openFolder(guest1.page, 'Reports')
    await expect(item(guest1.page, 'Q4 report.txt')).toBeVisible()
    await guest1.page.locator('[data-testid="fx-root-crumb"]').click()

    // List-only until requested: no progress, no transfers, no downloads.
    await guest1.page.waitForTimeout(700)
    expect(downloads1.length + downloads2.length).toBe(0)
    expect(await guest1.page.evaluate(() => window.NostrWebRTC.session.current()!.snapshot().incomingFile)).toBeNull()
    expect(await host.page.evaluate(() => window.NostrWebRTC.room.current()!.snapshot().transfers)).toEqual([])
    await expect(guest1.page.locator('[data-testid="fx-progress"]')).toHaveCount(0)
    await expect(host.page.locator('.files-summary .fs-transfers')).toHaveCount(0)

    // Host self-download of a local file copy.
    const [hostDl] = await Promise.all([
      host.page.waitForEvent('download'),
      item(host.page, 'blob.bin').locator('button[aria-label="Download copy of blob.bin"]').click(),
    ])
    expect(hostDl.suggestedFilename()).toBe('blob.bin')
    expect(Buffer.compare(await readDownload(hostDl), blobBuf)).toBe(0)

    // Guest 2 requests blob.bin (binary content preserved byte for byte).
    await expect(item(guest2.page, 'blob.bin')).toBeVisible({ timeout: 20_000 })
    const [dlG2] = await Promise.all([
      guest2.page.waitForEvent('download'),
      item(guest2.page, 'blob.bin').locator('button[aria-label="Download blob.bin"]').click(),
    ])
    expect(dlG2.suggestedFilename()).toBe('blob.bin')
    expect(Buffer.compare(await readDownload(dlG2), blobBuf)).toBe(0)
    await expect(guest2.page.locator('[data-testid="fx-progress"]')).toHaveCount(0, { timeout: 20_000 })
    await expect(host.page.locator('.files-summary .fs-transfers')).toHaveCount(0, { timeout: 15_000 })

    // Guest 1 and Guest 2 download notes.txt concurrently (one host transfer per peer).
    await openFolder(guest1.page, 'Documents')
    await openFolder(guest2.page, 'Documents')
    const [dlNotes1, dlNotes2] = await Promise.all([
      (async () => {
        const [dl] = await Promise.all([
          guest1.page.waitForEvent('download'),
          item(guest1.page, 'notes.txt').locator('button[aria-label="Download notes.txt"]').click(),
        ])
        return dl
      })(),
      (async () => {
        const [dl] = await Promise.all([
          guest2.page.waitForEvent('download'),
          item(guest2.page, 'notes.txt').locator('button[aria-label="Download notes.txt"]').click(),
        ])
        return dl
      })(),
    ])
    expect(dlNotes1.suggestedFilename()).toBe('notes.txt')
    expect(dlNotes2.suggestedFilename()).toBe('notes.txt')
    expect((await readDownload(dlNotes1)).equals(notesBuf)).toBe(true)
    expect((await readDownload(dlNotes2)).equals(notesBuf)).toBe(true)
    await expect(host.page.locator('.files-summary .fs-transfers')).toHaveCount(0, { timeout: 15_000 })
    expect(downloads1.length).toBe(1)
    expect(downloads2.length).toBe(2)

    // Guest 1 downloads the nested Q4 report.
    await openFolder(guest1.page, 'Reports')
    const [dlReport] = await Promise.all([
      guest1.page.waitForEvent('download'),
      item(guest1.page, 'Q4 report.txt').locator('button[aria-label="Download Q4 report.txt"]').click(),
    ])
    expect((await readDownload(dlReport)).toString('utf8')).toBe('Quarterly report — final numbers.\n')
    await guest1.page.locator('[data-testid="fx-root-crumb"]').click()

    // Hiding a folder removes its whole subtree from guests immediately...
    await openFolder(guest1.page, 'Documents')
    await item(host.page, 'Documents').locator('button[aria-label="Unshare Documents"]').click()
    await expect(item(host.page, 'Documents')).toHaveClass(/is-hidden-node/)
    await expect(item(host.page, 'Documents')).toContainText('Hidden')
    await expect(guest1.page.locator('.fx-item[data-name="Documents"]')).toHaveCount(0, { timeout: 15_000 })
    await expect(guest1.page.locator('.fx-crumbs')).not.toContainText('Documents')
    const sharedAfterHide = await guest1.page.evaluate(() =>
      window.NostrWebRTC.session
        .current()!
        .snapshot()
        .sharedNodes.map((n) => n.name)
        .sort(),
    )
    expect(sharedAfterHide).toEqual(['Media', 'blob.bin'])

    // ...and sharing it again restores the shared subtree (children kept their flags).
    await item(host.page, 'Documents').locator('button[aria-label="Share Documents"]').click()
    await expect(item(guest1.page, 'Documents')).toBeVisible({ timeout: 15_000 })
    const sharedAfterShow = await guest1.page.evaluate(() =>
      window.NostrWebRTC.session
        .current()!
        .snapshot()
        .sharedNodes.map((n) => n.name)
        .sort(),
    )
    expect(sharedAfterShow).toEqual(['Documents', 'Media', 'Q4 report.txt', 'Reports', 'blob.bin', 'notes.txt'])

    // Renaming a shared file updates the guest list live.
    await item(host.page, 'blob.bin').locator('button[aria-label="Rename blob.bin"]').click()
    await host.page.locator('input[aria-label="New name"]').fill('archive.bin')
    await host.page.locator('input[aria-label="New name"]').press('Enter')
    await expect(item(host.page, 'archive.bin')).toBeVisible()
    await expect(item(guest1.page, 'archive.bin')).toBeVisible({ timeout: 15_000 })
    await expect(item(guest1.page, 'blob.bin')).toHaveCount(0)

    // Deleting a file removes it from guests and from localStorage (tree + blob).
    const blobsBefore = await host.page.evaluate(
      () => Object.keys(localStorage).filter((k) => k.startsWith('nw.v1.fs.blob.')).length,
    )
    await item(host.page, 'archive.bin').locator('button[aria-label="Delete archive.bin"]').click()
    await fm.locator('[data-testid="fx-confirm-delete"]').click()
    await expect(item(host.page, 'archive.bin')).toHaveCount(0)
    await expect(item(guest1.page, 'archive.bin')).toHaveCount(0, { timeout: 15_000 })
    await expect
      .poll(
        async () =>
          await host.page.evaluate(
            () => Object.keys(localStorage).filter((k) => k.startsWith('nw.v1.fs.blob.')).length,
          ),
      )
      .toBe(blobsBefore - 1)

    // Deleting a folder removes it recursively (empty Media folder here).
    await item(host.page, 'Media').locator('button[aria-label="Delete Media"]').click()
    await fm.locator('[data-testid="fx-confirm-delete"]').click()
    await expect(item(host.page, 'Media')).toHaveCount(0)
    await expect(item(guest1.page, 'Media')).toHaveCount(0, { timeout: 15_000 })

    // Sidebar summary reflects the shared tree; close the file manager.
    await fm.getByRole('button', { name: 'Done' }).click()
    await expect(fm).toHaveCount(0)
    await expect(host.page.locator('.files-summary')).toContainText('2 shared files · 2 folders')

    // Persistence: reload the host tab, host a new room, and the file system is still there.
    await host.page.reload()
    await host.page.waitForSelector('.topbar')
    await createRoom(host.page, { title: 'Files room 2', slots: 1, hostName: 'Alice' })
    await expect(host.page.locator('[data-testid="host-open-offers"]')).toContainText('1/1', { timeout: 25_000 })
    await host.page.locator('[data-testid="host-files-open"]').click()
    const fm2 = host.page.locator('.modal')
    await expect(item(host.page, 'Documents')).toBeVisible()
    await expect(item(host.page, 'Media')).toHaveCount(0)
    await expect(item(host.page, 'archive.bin')).toHaveCount(0)
    await openFolder(host.page, 'Documents')
    await expect(item(host.page, 'notes.txt')).toBeVisible()
    await openFolder(host.page, 'Reports')
    await expect(item(host.page, 'Q4 report.txt')).toBeVisible()
    await fm2.getByRole('button', { name: 'Done' }).click()
    await host.page.locator('[data-testid="host-close"]').click()
    // Only the three offers of the first room (lost on reload) remain; the new room's offer was deleted.
    await expect.poll(async () => (await relayEvents(request, 30069)).length, { timeout: 15_000 }).toBe(3)

    await host.context.close()
    await guest1.context.close()
    await guest2.context.close()
  })

  test('private data-only room: files + chat work without media, downloads can be cancelled, and the file API manages the tree', async ({
    browser,
    request,
  }) => {
    test.setTimeout(120_000)
    await resetRelay(request)
    // Slow chunk pacing makes it possible to observe progress and cancel mid-transfer.
    const query = '?iceMs=500&fileChunkMs=20&renewMs=60000&offerTtl=120&answerTtl=60&answerWaitMs=20000'
    const host = await newClient(browser, query)
    const guest = await newClient(browser, query)
    const guestDownloads: Download[] = []
    guest.page.on('download', (d) => guestDownloads.push(d))

    await createRoom(host.page, {
      title: 'Secret files',
      slots: 1,
      audio: false,
      video: false,
      isPrivate: true,
      password: 'file-pass',
      hostName: 'Alice',
    })
    await expect(host.page.locator('[data-testid="host-open-offers"]')).toContainText('1/1', { timeout: 25_000 })
    await expect(host.page.locator('[data-testid="host-mic"]')).toHaveCount(0)
    await expect(host.page.locator('[data-testid="host-cam"]')).toHaveCount(0)
    await expect(host.page.locator('.controls')).toContainText('Data-only Pub')

    // Host prepares a folder with a small and a larger file before the guest joins.
    await host.page.locator('[data-testid="host-files-open"]').click()
    const fm = host.page.locator('.modal')
    await fm.locator('[data-testid="fx-new-folder"]').click()
    await fm.locator('input[placeholder="Folder name"]').fill('Private')
    await fm.locator('input[placeholder="Folder name"]').press('Enter')
    await openFolder(host.page, 'Private')
    const smallBuf = Buffer.from('secret hello through the encrypted data channel')
    const bigBuf = Buffer.alloc(1_200_000)
    for (let i = 0; i < bigBuf.length; i++) bigBuf[i] = (i * 13 + 7) & 0xff
    await fm
      .locator('[data-testid="explorer-file-input"]')
      .setInputFiles([
        { name: 'small.txt', mimeType: 'text/plain', buffer: smallBuf },
        { name: 'big.bin', mimeType: 'application/octet-stream', buffer: bigBuf },
      ])
    await expect(item(host.page, 'small.txt')).toBeVisible()
    await expect(item(host.page, 'big.bin')).toBeVisible()
    await fm.getByRole('button', { name: 'Done' }).click()

    // Private rooms never appear in WebRTC rooms; the host invites the guest via Nostr
    // (reusing the active private room + password) and the guest joins from the invitation.
    await expect.poll(async () => (await relayEvents(request, 30069)).length).toBe(1)
    await guest.page.waitForTimeout(500)
    await expect(guest.page.locator('.offer-card')).toHaveCount(0)
    expect(await guest.page.evaluate(() => window.NostrWebRTC.offers.rooms())).toEqual([])
    const guestNpub = await guest.page.evaluate(() => window.NostrWebRTC.identity.getNpub())
    const invite = await host.page.evaluate(async (npub) => {
      const res = await window.NostrWebRTC.messenger.inviteToRoom(npub, {})
      return res.invite
    }, guestNpub)
    expect(invite.title).toBe('Secret files')
    expect(invite.password).toBe('file-pass')
    await guest.page.evaluate(
      async (inv) => {
        await window.NostrWebRTC.messenger.acceptInvite(inv, {
          name: 'Bob',
          tracks: { mic: false, cam: false, screen: false },
        })
      },
      invite,
    )
    await expectGuestConnected(guest.page)
    await expect(guest.page.locator('[data-testid="guest-title"]')).toHaveText('Secret files')
    await expect(guest.page.locator('.tile')).toHaveCount(0)
    await expect(guest.page.locator('.controls')).toContainText('Data-only Pub — Pub Chat & files only')
    await expect(guest.page.locator('.files-box .count-pill')).toHaveText('2')
    await expect(guest.page.locator('.files-box')).not.toContainText('small.txt') // inside Private folder

    // Chat works without media (host <-> guest).
    await sendChat(host.page, 'hello secret room')
    await expectChat(guest.page, 'hello secret room')
    await sendChat(guest.page, 'hi from the guest')
    await expectChat(host.page, 'hi from the guest')

    // Guest browses the folder tree and sees metadata only.
    await openFolder(guest.page, 'Private')
    await expect(item(guest.page, 'small.txt')).toContainText('small.txt')
    await expect(item(guest.page, 'big.bin')).toBeVisible()
    await guest.page.waitForTimeout(500)
    expect(guestDownloads.length).toBe(0)

    // Request the big file, watch progress on both sides, then cancel mid-transfer.
    await item(guest.page, 'big.bin').locator('button[aria-label="Download big.bin"]').click()
    await expect(guest.page.locator('[data-testid="fx-progress"]')).toBeVisible({ timeout: 10_000 })
    await expect(host.page.locator('.files-summary .fs-transfers')).toBeVisible({ timeout: 10_000 })
    await expect(guest.page.locator('[data-testid="fx-progress"]')).toContainText('big.bin')
    await guest.page.locator('[data-testid="fx-cancel"]').click()
    await expect(guest.page.locator('[data-testid="fx-progress"]')).toHaveCount(0)
    await expect(host.page.locator('.files-summary .fs-transfers')).toHaveCount(0, { timeout: 10_000 })
    await guest.page.waitForTimeout(500)
    expect(guestDownloads.length).toBe(0)
    expect(await guest.page.evaluate(() => window.NostrWebRTC.session.current()!.snapshot().incomingFile)).toBeNull()
    expect(await host.page.evaluate(() => window.NostrWebRTC.room.current()!.snapshot().transfers)).toEqual([])

    // After cancelling, a normal download still works.
    const [smallDl] = await Promise.all([
      guest.page.waitForEvent('download'),
      item(guest.page, 'small.txt').locator('button[aria-label="Download small.txt"]').click(),
    ])
    expect(smallDl.suggestedFilename()).toBe('small.txt')
    expect(Buffer.compare(await readDownload(smallDl), smallBuf)).toBe(0)
    await expect(guest.page.locator('[data-testid="fx-progress"]')).toHaveCount(0)

    // ---- API: addFiles / rename / share / delete + requestFile via window.NostrWebRTC ----
    const apiFile = await host.page.evaluate(async () => {
      const room = window.NostrWebRTC.room.current()!
      const folder = room.snapshot().filesystem.nodes.find((n) => n.name === 'Private')!
      const file = new File([new TextEncoder().encode('api file content')], 'api.txt', { type: 'text/plain' })
      const result = await room.addFiles([file], folder.id)
      const node = result.accepted[0]
      const renamed = room.renameNode(node.id, 'api-renamed.txt')
      return {
        id: node.id,
        parentId: folder.id,
        acceptedName: node.name,
        rejected: result.rejected,
        renamed,
        usedBytes: room.snapshot().filesystem.usedBytes,
        limitBytes: room.snapshot().filesystem.limitBytes,
      }
    })
    expect(apiFile.acceptedName).toBe('api.txt')
    expect(apiFile.rejected).toEqual([])
    expect(apiFile.renamed).toBe(true)
    expect(apiFile.usedBytes).toBeGreaterThan(smallBuf.length + bigBuf.length)
    expect(apiFile.limitBytes).toBe(2 * 1024 * 1024)

    await expect
      .poll(
        async () =>
          await guest.page.evaluate(() =>
            window.NostrWebRTC.session
              .current()!
              .snapshot()
              .sharedNodes.some((n) => n.name === 'api-renamed.txt'),
          ),
        { timeout: 15_000 },
      )
      .toBe(true)

    // Guest requests it through the API; the browser saves the file.
    const [apiDl] = await Promise.all([
      guest.page.waitForEvent('download'),
      guest.page.evaluate((id) => window.NostrWebRTC.session.current()!.requestFile(id), apiFile.id).then((ok) => {
        expect(ok).toBe(true)
      }),
    ])
    expect(apiDl.suggestedFilename()).toBe('api-renamed.txt')
    expect((await readDownload(apiDl)).toString('utf8')).toBe('api file content')

    // Unknown ids are refused.
    const unknown = await guest.page.evaluate(() => window.NostrWebRTC.session.current()!.requestFile('deadbeef'))
    expect(unknown).toBe(false)

    // Hiding the file streams the updated tree without it; deleting frees the blob key.
    expect(await host.page.evaluate((id) => window.NostrWebRTC.room.current()!.setNodeShared(id, false), apiFile.id)).toBe(true)
    await expect
      .poll(
        async () =>
          await guest.page.evaluate(
            (id) => window.NostrWebRTC.session.current()!.snapshot().sharedNodes.some((n) => n.id === id),
            apiFile.id,
          ),
        { timeout: 15_000 },
      )
      .toBe(false)
    expect(
      await host.page.evaluate((id) => localStorage.getItem('nw.v1.fs.blob.' + id) !== null, apiFile.id),
    ).toBe(true)
    expect(await host.page.evaluate((id) => window.NostrWebRTC.room.current()!.deleteNode(id), apiFile.id)).toBe(true)
    expect(await host.page.evaluate((id) => localStorage.getItem('nw.v1.fs.blob.' + id) === null, apiFile.id)).toBe(true)
    expect(
      await host.page.evaluate((id) => window.NostrWebRTC.room.current()!.snapshot().filesystem.nodes.some((n) => n.id === id), apiFile.id),
    ).toBe(false)

    // Cleanup: both new files are still listed; close the room.
    await expect(host.page.locator('.files-summary')).toContainText('2 shared files')
    await host.page.locator('[data-testid="host-close"]').click()
    await expect.poll(async () => (await relayEvents(request, 30069)).length, { timeout: 15_000 }).toBe(0)
    await guest.page.locator('[data-testid="guest-leave"]').click()

    await host.context.close()
    await guest.context.close()
  })
})

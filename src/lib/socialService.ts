/**
 * Nostr social service.
 *
 * Standard kind-1 reading/pagination lives in FeedService (global + following,
 * no hashtag requirement). This service keeps the Nostr Pub publishing/media/
 * radio/discussion compatibility layer and delegates feed queries to
 * FeedService so there is one social event cache.
 */
import { computed, reactive, ref, watch, type Ref } from 'vue'
import type { Event, EventTemplate } from 'nostr-tools'
import { nostr as defaultNostr, type NostrService } from './nostr'
import { KINDS, normalizeHashtag, verifySignedEvent } from './protocol'
import { describeError } from './ui'
import { FeedService } from './feedService'
import { blossomService } from './blossomService'
import {
  SOCIAL_MARKERS,
  buildDiscussionAnnouncementTemplate,
  buildRadioAnnouncementTemplate,
  buildSocialMediaChunkTemplate,
  buildSocialPostTemplate,
  buildSocialMediaChunks,
  hashSocialMedia,
  parseDiscussionAnnouncementEvent,
  parseRadioAnnouncementEvent,
  parseSocialMediaChunkEvent,
  type SocialAnnouncementRecord,
  type SocialDiscussionInfo,
  type SocialMediaRef,
  type SocialPostRecord,
  type SocialRadioInfo,
  type StandardMediaAttachment,
} from './socialProtocol'

export interface SocialMediaUploadInput {
  dataUrl: string
  name: string
  mime: string
  size: number
  type?: 'image' | 'audio'
  alt?: string
  durationSec?: number
}

export interface PublishPostInput {
  title?: string
  body: string
  hashtags?: string[]
  images?: SocialMediaUploadInput[]
  /** Cross-client media attachments (NIP-92 imeta). */
  attachments?: StandardMediaAttachment[]
  mentions?: string[]
  music?: SocialMediaUploadInput
  musicTitle?: string
  musicArtist?: string
  discussion?: SocialDiscussionInfo
  donation?: import('./socialProtocol').SocialPostDonationInfo
}

export function socialMediaCacheKey(authorPubkey: string, mediaId: string): string {
  return `${authorPubkey}:${mediaId}`
}

export class SocialService {
  readonly feed: FeedService
  readonly announcements = ref<SocialAnnouncementRecord[]>([])
  readonly mediaCache = reactive<Record<string, string>>({})
  readonly mediaLoading = reactive<Record<string, boolean>>({})
  readonly mediaErrors = reactive<Record<string, string>>({})
  readonly loaded = ref(true)

  private readonly nostr: NostrService
  private discussionMap = new Map<string, SocialAnnouncementRecord[]>()
  private radioMap = new Map<string, SocialAnnouncementRecord>()
  private announcementMap = new Map<string, SocialAnnouncementRecord>()
  private seenAnnouncementIds = new Set<string>()
  private stopModerationWatch: (() => void) | null = null
  private started = false

  constructor(nostr: NostrService = defaultNostr) {
    this.nostr = nostr
    this.feed = new FeedService(nostr)
  }

  get posts(): Ref<SocialPostRecord[]> {
    return this.feed.posts as unknown as Ref<SocialPostRecord[]>
  }

  get loading(): Ref<boolean> {
    return this.feed.loading as unknown as Ref<boolean>
  }

  get globalPosts(): Ref<SocialPostRecord[]> {
    return this.feed.globalPosts as unknown as Ref<SocialPostRecord[]>
  }

  get followingPosts(): Ref<SocialPostRecord[]> {
    return this.feed.followingPosts as unknown as Ref<SocialPostRecord[]>
  }

  get activeFeed() {
    return this.feed.activeFeed
  }

  start(): void {
    if (this.started) return
    this.started = true
    this.feed.setRawEventObserver((event) => this.indexRawNote(event))
    this.feed.start()
    this.stopModerationWatch = watch(
      () => this.announcements.value.length,
      () => this.publishAnnouncements(),
    )
  }

  stop(): void {
    if (!this.started) return
    this.started = false
    this.feed.setRawEventObserver(null)
    this.feed.stop()
    this.stopModerationWatch?.()
    this.stopModerationWatch = null
  }

  refresh(): void {
    this.feed.refresh()
  }

  private indexRawNote(event: Event): void {
    if (event.kind !== KINDS.NOTE) return
    if (this.seenAnnouncementIds.has(event.id)) return
    const discussion = parseDiscussionAnnouncementEvent(event)
    if (discussion) {
      this.seenAnnouncementIds.add(event.id)
      this.indexAnnouncement(discussion)
      return
    }
    const radio = parseRadioAnnouncementEvent(event)
    if (radio) {
      this.seenAnnouncementIds.add(event.id)
      this.indexAnnouncement(radio)
    }
  }

  private indexAnnouncement(record: SocialAnnouncementRecord): void {
    if (record.kind === 'discussion') {
      const list = this.discussionMap.get(record.postId) ?? []
      if (!list.some((entry) => entry.id === record.id)) {
        list.push(record)
        list.sort((a, b) => b.createdAt - a.createdAt)
        this.discussionMap.set(record.postId, list)
      }
    } else {
      const info = record.info as SocialRadioInfo
      const existing = this.radioMap.get(info.roomKey)
      if (!existing || record.createdAt >= existing.createdAt) {
        this.radioMap.set(info.roomKey, record)
      }
    }
    this.announcementMap.set(record.id, record)
    this.publishAnnouncements()
  }

  private publishAnnouncements(): void {
    const discussions = [...this.discussionMap.values()].flat()
    this.announcements.value = [...discussions, ...this.radioMap.values()].sort(
      (a, b) => b.createdAt - a.createdAt,
    )
  }

  getPost(eventId: string): SocialPostRecord | undefined {
    return this.feed.getPost(eventId)
  }

  /** All indexed posts including moderated-hidden ones (used only by the moderator dashboard). */
  allPosts(): SocialPostRecord[] {
    return this.feed.allPosts()
  }

  rootIdFor(record: SocialPostRecord): string {
    return this.feed.rootIdFor(record)
  }

  rootPosts(): SocialPostRecord[] {
    return this.feed.rootPosts()
  }

  repliesFor(rootEventId: string): SocialPostRecord[] {
    return this.feed.repliesFor(rootEventId)
  }

  discussionFor(postId: string): SocialDiscussionInfo | null {
    const liveAnnouncements = this.announcements.value
    const post = this.feed.getPost(postId)
    if (post?.payload.discussion) return post.payload.discussion
    const fromAnnouncements = liveAnnouncements
      .filter((entry) => entry.kind === 'discussion' && entry.postId === postId)
      .sort((a, b) => b.createdAt - a.createdAt)[0]
    if (fromAnnouncements) return fromAnnouncements.info as SocialDiscussionInfo
    const list = this.discussionMap.get(postId)
    const info = list?.[0]?.info as SocialDiscussionInfo | undefined
    return info ?? null
  }

  radioStations(): SocialRadioInfo[] {
    void this.announcements.value
    return [...this.radioMap.values()]
      .map((record) => record.info as SocialRadioInfo)
      .filter((info) => info.live)
      .sort((a, b) => b.createdAt - a.createdAt)
  }

  mediaKeyFor(post: SocialPostRecord, ref: SocialMediaRef): string {
    return socialMediaCacheKey(post.payload.authorPubkey, ref.id)
  }

  cachedMedia(post: SocialPostRecord, ref: SocialMediaRef): string | null {
    return this.mediaCache[this.mediaKeyFor(post, ref)] ?? null
  }

  /** Fetch, reconstruct and hash-verify legacy chunked media from relays. */
  async fetchMedia(post: SocialPostRecord, ref: SocialMediaRef): Promise<string> {
    const key = this.mediaKeyFor(post, ref)
    const cached = this.mediaCache[key]
    if (cached) return cached
    if (this.mediaLoading[key]) {
      while (this.mediaLoading[key]) await new Promise((resolve) => setTimeout(resolve, 50))
      if (this.mediaCache[key]) return this.mediaCache[key]
    }
    this.mediaLoading[key] = true
    this.mediaErrors[key] = ''
    try {
      const dTags = Array.from({ length: ref.chunks }, (_, index) => `${ref.id}-p${index}`)
      const events = await this.nostr.fetchEvents(
        {
          kinds: [KINDS.SOCIAL_MEDIA],
          authors: [post.payload.authorPubkey],
          '#d': dTags,
        },
        { timeoutMs: 6000 },
      )
      const parts = new Array<string>(ref.chunks).fill('')
      const found = new Array<boolean>(ref.chunks).fill(false)
      for (const event of events) {
        if (event.pubkey.toLowerCase() !== post.payload.authorPubkey) continue
        try {
          if (!verifySignedEvent(event)) continue
          const chunk = parseSocialMediaChunkEvent(event)
          if (chunk.mediaId !== ref.id || chunk.total !== ref.chunks) continue
          if (chunk.sha256 !== ref.sha256 || chunk.index >= ref.chunks) continue
          parts[chunk.index] = chunk.part
          found[chunk.index] = true
        } catch {
          /* skip malformed chunk */
        }
      }
      if (found.some((ok) => !ok)) {
        throw new Error(`Media ${ref.name} is incomplete on the current relays (${found.filter(Boolean).length}/${ref.chunks} chunks)`)
      }
      const dataUrl = parts.join('')
      if (hashSocialMedia(dataUrl) !== ref.sha256) throw new Error('Media hash mismatch — refusing tampered media')
      if (!dataUrl.startsWith(`data:${ref.mime};base64,`)) throw new Error('Media MIME mismatch')
      this.mediaCache[key] = dataUrl
      return dataUrl
    } catch (err) {
      this.mediaErrors[key] = describeError(err)
      throw err
    } finally {
      this.mediaLoading[key] = false
    }
  }

  private async signEvent(template: EventTemplate): Promise<Event> {
    if (typeof this.nostr.signTemplateAsync === 'function') return await this.nostr.signTemplateAsync(template)
    return this.nostr.sign(template)
  }

  private async uploadMedia(input: SocialMediaUploadInput): Promise<SocialMediaRef> {
    if (input.dataUrl.length > 5_800_000) throw new Error('Media upload is too large (max ~4 MB file)')
    const built = buildSocialMediaChunks({
      dataUrl: input.dataUrl,
      name: input.name,
      mime: input.mime,
      size: input.size,
      ...(input.type ? { type: input.type } : {}),
      ...(input.alt ? { alt: input.alt } : {}),
      ...(input.durationSec !== undefined ? { durationSec: input.durationSec } : {}),
    })
    const hashtag = normalizeHashtag(this.nostr.hashtag.value)
    for (const chunk of built.chunks) {
      const template = buildSocialMediaChunkTemplate(chunk, { hashtag })
      const event = await this.signEvent(template)
      const res = await this.nostr.publishSigned(event, `social media ${built.mediaId} chunk ${chunk.index + 1}/${chunk.total}`)
      if (res.ok === 0) throw new Error('No relay accepted the media upload — try a smaller file or check Settings → Relays')
    }
    this.mediaCache[socialMediaCacheKey(this.nostr.pubkey.value, built.mediaId)] = input.dataUrl
    return built.ref
  }

  private async publishPostTemplate(template: EventTemplate, label: string): Promise<SocialPostRecord> {
    const event = await this.signEvent(template)
    const res = await this.nostr.publishSigned(event, label)
    if (res.ok === 0) throw new Error('No relay accepted the post — check Settings → Relays')
    await this.feed.ingestEventAsync(event, true)
    const record = this.feed.getPost(event.id)
    if (!record) throw new Error('Post was published but could not be indexed locally')
    return record
  }

  async publishPost(input: PublishPostInput): Promise<SocialPostRecord> {
    const me = this.nostr.pubkey.value
    if (!me) throw new Error('No Nostr identity available')
    const { platformModerationService } = await import('./platformModerationService')
    platformModerationService.assertCanPublishContent(me, 'post')
    const images = (input.images ?? []).slice(0, 6)
    const media: SocialMediaRef[] = []
    const attachments: StandardMediaAttachment[] = [...(input.attachments ?? [])]
    for (const image of images) {
      if (blossomService.hasConfiguredServer()) {
        try {
          const uploaded = await blossomService.uploadDataUrl(image.dataUrl, {
            name: image.name,
            mime: image.mime,
            ...(image.alt ? { alt: image.alt } : {}),
          })
          attachments.push(uploaded)
          continue
        } catch {
          // Clear fallback: fall through to the existing chunked Nostr Pub media system.
        }
      }
      media.push(await this.uploadMedia({ ...image, type: 'image' }))
    }
    let music: { title: string; artist?: string; mediaId: string } | undefined
    if (input.music) {
      const ref = await this.uploadMedia({ ...input.music, type: 'audio' })
      media.push(ref)
      music = {
        title: input.musicTitle?.trim().slice(0, 120) || input.music.name.slice(0, 120) || 'Untitled track',
        ...(input.musicArtist?.trim() ? { artist: input.musicArtist.trim().slice(0, 120) } : {}),
        mediaId: ref.id,
        ...(ref.durationSec ? { durationSec: ref.durationSec } : {}),
      }
    }
    const template = buildSocialPostTemplate(
      {
        authorPubkey: me,
        ...(input.title?.trim() ? { title: input.title.trim() } : {}),
        body: input.body,
        hashtags: input.hashtags ?? [],
        media,
        ...(attachments.length ? { attachments } : {}),
        ...(input.mentions?.length ? { mentions: input.mentions } : {}),
        ...(music ? { music } : {}),
        ...(input.discussion ? { discussion: input.discussion } : {}),
        ...(input.donation ? { donation: input.donation } : {}),
      },
      { hashtag: normalizeHashtag(this.nostr.hashtag.value) },
    )
    return this.publishPostTemplate(template, `social post ${(input.title ?? input.body).slice(0, 24)}`)
  }

  async publishReply(
    parent: SocialPostRecord,
    input: { body: string; images?: SocialMediaUploadInput[]; attachments?: StandardMediaAttachment[]; music?: SocialMediaUploadInput; musicTitle?: string; musicArtist?: string },
  ): Promise<SocialPostRecord> {
    const me = this.nostr.pubkey.value
    if (!me) throw new Error('No Nostr identity available')
    const { platformModerationService } = await import('./platformModerationService')
    platformModerationService.assertCanPublishContent(me, 'post')
    const media: SocialMediaRef[] = []
    for (const image of (input.images ?? []).slice(0, 6)) media.push(await this.uploadMedia({ ...image, type: 'image' }))
    let music: { title: string; artist?: string; mediaId: string } | undefined
    if (input.music) {
      const ref = await this.uploadMedia({ ...input.music, type: 'audio' })
      media.push(ref)
      music = {
        title: input.musicTitle?.trim().slice(0, 120) || input.music.name.slice(0, 120) || 'Untitled track',
        ...(input.musicArtist?.trim() ? { artist: input.musicArtist.trim().slice(0, 120) } : {}),
        mediaId: ref.id,
      }
    }
    const rootId = this.feed.rootIdFor(parent)
    const template = buildSocialPostTemplate(
      {
        authorPubkey: me,
        body: input.body,
        replyTo: {
          eventId: parent.eventId,
          authorPubkey: parent.payload.authorPubkey,
          rootId,
          ...(parent.payload.authorPubkey && parent.payload.replyTo?.rootAuthorPubkey
            ? { rootAuthorPubkey: parent.payload.replyTo.rootAuthorPubkey }
            : {}),
        },
        parentAuthorPubkey: parent.payload.authorPubkey,
        media,
        ...(input.attachments?.length ? { attachments: input.attachments } : {}),
        ...(music ? { music } : {}),
      },
      { hashtag: normalizeHashtag(this.nostr.hashtag.value) },
    )
    return this.publishPostTemplate(template, `reply to ${parent.eventId.slice(0, 10)}…`)
  }

  async publishDiscussion(postId: string, info: SocialDiscussionInfo): Promise<SocialAnnouncementRecord> {
    const me = this.nostr.pubkey.value
    if (!me) throw new Error('No Nostr identity available')
    if (info.hostPubkey !== me) throw new Error('Only the discussion host can publish this room')
    const template = buildDiscussionAnnouncementTemplate(postId, info, {
      hashtag: normalizeHashtag(this.nostr.hashtag.value),
    })
    const event = await this.signEvent(template)
    const res = await this.nostr.publishSigned(event, `post discussion ${postId.slice(0, 10)}…`)
    if (res.ok === 0) throw new Error('No relay accepted the discussion announcement')
    this.indexRawNote(event)
    const record = this.announcementMap.get(event.id)
    if (!record) throw new Error('Discussion announcement could not be indexed')
    return record
  }

  async publishRadio(info: SocialRadioInfo, text?: string): Promise<SocialAnnouncementRecord> {
    const me = this.nostr.pubkey.value
    if (!me) throw new Error('No Nostr identity available')
    if (info.hostPubkey !== me) throw new Error('Only the radio host can publish this station')
    const template = buildRadioAnnouncementTemplate(info, {
      hashtag: normalizeHashtag(this.nostr.hashtag.value),
      ...(text ? { text } : {}),
    })
    const event = await this.signEvent(template)
    const res = await this.nostr.publishSigned(event, `radio ${info.title.slice(0, 24)}`)
    if (res.ok === 0) throw new Error('No relay accepted the radio announcement')
    this.indexRawNote(event)
    const record = this.announcementMap.get(event.id)
    if (!record) throw new Error('Radio announcement could not be indexed')
    return record
  }

  async endRadio(info: SocialRadioInfo): Promise<void> {
    if (!info.isPrivate && info.password) {
      delete info.password
    }
    await this.publishRadio({ ...info, live: false })
  }
}

export const socialService = new SocialService(defaultNostr)

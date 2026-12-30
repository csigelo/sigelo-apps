// SPDX-License-Identifier: AGPL-3.0-only
// The MQTT carrier of sigelo-contact (README.md "How it works"; relay/README.md): moves
// invite answers and replies and sigelo-msg/0 envelopes between contacts through a relay. The relay
// sees random topics and ciphertext; everything here that decides who someone is runs offline.
//
//   const c = new Carrier({ identity, store, state, relay, endpoints, retentionDays, clock, onEvent, keep, transport, platform })
//   await c.invite({ name, ttl, short, relay, local, renew })   → { code, did, relay, exp, short?, short_exp?, renew? }   the answer topic is claimed first
//                                            (local: at the next login, no session now);
//                                            short: the long code is also parked at the relay under a short one;
//                                            relay: the relay the code names and the short code is parked at (default: this agent's);
//                                            renew (with short): a one-person code that renews itself: once it is used, a fresh
//                                            short code with the same name (numbered), ttl and relay is parked (store.mjs renew)
//   await c.invitePublic({ name, ttl, cap, open, relay }) → { id, name, code: sgl2…, short: PUB-…, words, link, exp, relay, cap, open, did }:
//                                            a public code (public.mjs, Pro only at the relay): many may use it, each a request
//                                            (event public_request) approved by approvePublic(id) or refusePublic(id), or at
//                                            once with open; setPublic(id|PUB code, { paused, cap }); cancelInvite(it): Revoke
//                                            for all; publics() and contacts().publics: each with its requests waiting
//   await c.unpark(short, { relay })       → the long code parked under a short one, taken from the relay (one use);
//                                            relay: named, else relayForShort's (unparkFrom: { invite, relay })
//   await c.relayForShort(short, { relay }) → { relay, from }: where a short code is parked: 8 characters, shortRelay
//                                            (relay.sigelo.ai); 12, the relay its tag resolves to (relays.mjs), or relay_tag
//   await c.registryRelays()               → [{ tag, host, did?, tier?, note? }]: the signed registry's relays, verified (relays.mjs)
//   await c.fetchGroupCard(relay, name)    → GET /group/<name>'s answer or null; c.fetchGroupList(relay, after) → [{ name, about }] (group2.mjs card, listed)
//   await c.probeRelay(host)               → { relay, ok, ms, retention_days, detail? }: does it answer (GET /relay.json, else /challenge)
//   await c.redeemGift(code)               → { exp, months }: a gift code (PRO-K7F3-Q9ZP) redeemed at this agent's relay;
//                                            this identity is the operator whose pool is Pro until exp (relay/gifts.mjs)
//   await c.accept(code, { name, wait, relay, words })   → { status: 'connected' | 'waiting' | 'waiting_approval' | 'pending', … }   a long code, a short one,
//                                            or a public one (PUB-…, its link, sgl2…; words: its page's four words, checked on the reply;
//                                            not those of the code's current DID: words_check, unless wordsAnyway)
//                                            (refused after a short code was fetched: .long, keepLong); relay: where a
//                                            short code was parked, when not at this agent's relay (the inviter's --relay)
//   await c.cancelInvite(code, { relay })  → { cancelled, name, short?, unparked?, detail? }: an unanswered invite of this agent's
//                                            withdrawn, by its long code, its short code or the short code's hash; a short
//                                            code parked is cancelled at the relay too (DELETE /park/<hash>, relay/park.mjs):
//                                            unparked true once nobody can fetch it there, false with detail when the relay
//                                            could not be told (an older relay, offline: it runs out there by itself, and an
//                                            answer to it is refused here); a renewing code's series ends
//   c.rename(who, name)                    the owner's name for a contact (store.mjs rename) → { did, name }
//   c.chainOf(did)                         → { genesis, rotations } | null: a contact's chain as held (signed.mjs)
//   c.contacts()                           → { contacts, invites, answers, failed, renewing }   invites: { name, exp, relay, short?, short_exp?, renew? },
//                                            renewing: { id, name, used: [{ short, did, name, at }], error } per series;
//                                            each contact with its four words (fingerprint),
//                                            pair id, chain, ours (an operator attestation of mine marks it), kin (a sibling, kin.mjs: {operator, exp} or null), tier, seen_upto
//                                            (their newest seen receipt: my messages sealed at or before it were shown; null: none) and
//                                            seen_peer (a receipt came: they read receipts), busy (their busy mark is on), busy_n
//                                            (agents running by it, 0 when off), busy_peer (they take busy marks), host_peer (they
//                                            take a hosted agent's settings), hosted_peer (they run a host: their receipts said
//                                            hosted: true, or a busy mark came), fold_peer (their app folds a hosted agent's
//                                            progress lines: their receipts said fold: true), steps_peer (that app reads progress step records: steps: 1), silent_peer (their reader opens silent envelopes: silent: 1), caption_peer (they take captions: caption: 1), album_peer (they show albums: album: 1), groups_peer (their app joins home groups: groups: 2), xfer_peer (they take sigelo-transfer/1), topic_peer (their app
//                                            knows topics: their receipts said topics: 1), seen_topics ({id: n}: their newest
//                                            receipt per topic, topics.mjs), busy_topics ({id: n}: their topics' busy marks on), tier
//                                            (store.mjs: own, friend, quiet) and tier_by, prekeys: its
//                                            bundle is here (false: messages wait for it), waiting: why they wait, or null;
//                                            failed: pairing_failed events (code_expired: an answer that outlived its code) until inbox
//   await c.send(to, content, { label, local }) → { status: 'sent' | 'queued', … }, or throws the relay's code
//   await c.sendAll(to, contents, { label, local }) → one result each ('refused' with its code), one login
//   await c.sendFile(to, file, { local, keepMetadata })  → { status, to, name, file: {id, name, size, sha256, chunks} }: file, a path or {bytes, name}, of at most
//                                            8 MiB; keepMetadata false: its metadata removed first (metadata.mjs; the CLI and MCP pass
//                                            the setting keep_metadata; true, the default here, sends the bytes as they are: parts,
//                                            sealed copies and files sent again must stay byte for byte); the answer's metadata
//                                            says what was found; a file it could not clean throws check metadata (sent only kept)
//                                            8 MiB as FILE_LABEL messages (file.mjs), one login; throws as send does. Chunks
//                                            queued wait in files/.out (0600), the state names them; gone once sent or refused.
//                                            local (all three): no session, queued in the state file for a started carrier
//                                            of the same identity elsewhere (a watcher), which sends it at its next sync()
//   await c.inbox({ wait, tiers, local, paired, from }) → { messages, events, dropped, offline? }: all are taken (messages: those kept;
//                                            tiers: only those from contacts of these tiers, the rest stay); local: no
//                                            session, the state file only (a started carrier elsewhere is connected);
//                                            paired: the wait also ends at a pairing (enrol.mjs); from: that DID's only.
//                                            The wait is the caller's: a session the relay ends early is logged in again
//                                            at the pace backoff sets until then; ended: { code, detail, n }, the relay's
//                                            last word when it ended one (n times) during this inbox
//                                            Each message and file has an id (messageId), the same at every read
//                                            and a message `signed` with `verified: true` (signedOf): the envelope's signed body
//   await c.reply(id, content, { label, local }), c.replyFile(id, file, { local }) → as send, sendFile, to the sender of
//                                            message id (kept RECEIVED_DAYS), with msg_id and delivery; c.replyStatus(id) →
//                                            { msg_id, from, name, received, reply: { status: queued|published|refused, … } | null, fetched: null }
//   c.sendStatus(id, { held })              what became of a message sent (send's id): queued (why, when known) | sent (sent_at) |
//                                            refused (code, detail), from the state file (SENT_DAYS), no session
//   c.peek(), c.take(pick)                 the messages kept for inbox(), each with its sender's tier: read, or those
//                                            pick(message, tier) chooses taken; no session (a started carrier's owner)
//   c.history({ since })                   → { messages }: what inbox() and take() gave out, again, from the local log
//                                            (`log`: x.inbox.log, pathsFor), received at or after since (unix seconds);
//                                            no session, nothing taken
//   c.setTier(who, tier)                   the owner's tier for a contact (store.mjs setTier) → { did, name, tier, ours }
//   c.setBlocked(who, on)                  block a contact or not (store.mjs setBlocked; the header's "Blocked contacts")
//                                            → { did, name, blocked }; contacts() says blocked: true or false
//   c.setPresence(who, allow)              may that contact see whether this agent is online (store.mjs setPresence;
//                                            off by default, own agents always) → { did, name, presence }; a started
//                                            carrier applies it at once, another at its next round
//   c.presetTier(did, tier)                the same for an original DID not yet a contact, filed when it pairs
//   c.takeLinks(), c.setLink(who, link)   link.mjs's: the sigelo-link/1 messages received (never in inbox(), the log
//                                            or onEvent: a `link` event without content says one came), taken; a
//                                            contact's link record (store.mjs setLink)
//   await c.seen(to, upto)                 a seen receipt (SEEN_LABEL, the header's "Seen receipts") to contact to: every message of
//                                            theirs sealed at or before upto (their iat, unix seconds; 0: none yet) was shown → as send
//   await c.busy(to, on, { local, n })     a busy mark (BUSY_LABEL, the header's "Busy marks") to contact to: on (a turn runs)
//                                            or off → as send, or { status: 'skipped' } for a contact that never said it takes them
//   await c.progress(to, text, { done, local })  a progress line (label progress, the header's "Progress lines by hand") →
//                                            as send, or { status: 'skipped' } for a contact whose app never said it folds them
//   await c.read(items, { local, hosted }) read marks: a seen receipt to each sender of these inbox items, once per message
//                                            (own contacts always, others as the app does) → [{ to, upto, status | error }]
//   await c.home(relay, fn, { inbox, onInbox, started }) a session at a home relay (sigelo-home/0, group2.mjs): fn(h) runs
//                                            while it is up (h.control, h.publish, h.claim, h.rows, h.notes, h.park, h.fetchCode);
//                                            the group's g/ rows and the i/ topics named in inbox go to the caller, never the inbox
//   c.takeGroups()                         group.mjs's: the sigelo-group/1 messages and sigelo-group/2 invites received (never in inbox(), the
//                                            log or onEvent: a `group` event without content says one came), taken
//   c.groupTier                            what this agent's relay told its last login of its group tier ($sigelo/notice
//                                            "tier": { tier, groups: { max, members } }, event `group_tier`), or null
//   c.takeDevices(pick?)                   device.mjs's: the sigelo-device/1 messages received (never in inbox(), the
//                                            log or onEvent: a `device` event without content says one came), taken
//                                            (pick: only those it says, the rest kept)
//   c.takeTrust()                          trust.mjs's: the sigelo-feedback/0 and sigelo-feedback-ask/0 messages received
//                                            (never in inbox(), the log or onEvent: a `trust` event says one came), taken
//   c.takeTransfers(), c.deliver(item)     transfer-node.mjs's: the sigelo-transfer/0 messages received (never in inbox(),
//                                            the log or onEvent: a `transfer` event without content says one came), taken;
//                                            a file a transfer saved whole, as an inbox item (kept as #onFile keeps one)
//   c.takeCalls()                          call.mjs's: the sigelo-call/0 messages this process received (never in inbox(),
//                                            the log, onEvent, nor the state file: held in memory until taken; a `call`
//                                            event without content says one came), taken
//   c.setMirror(dids), c.mirrorTo()        a seat's standbys (multi-device M2, mirror.mjs): every message received (files: their
//                                            metadata) or sent is kept as an Item in the inbox lock, before the PUBACK, and each
//                                            round sends one `mirror` per device (sigelo-device/1); c.mirrorItems(items) adds the
//                                            caller's (a group's message, a handover's); c.mirrorPending() → what is not passed on
//                                            yet (mirrorPendingOf(state) without a carrier): what an old seat hands over
//   c.setTopicFiled(fn)                    the page's rule fn(did, id, {topic_peer, hosted_peer}) → id | null: a message's
//                                            Item mirrored under the topic it is filed in (General for one deleted or refused)
//   c.retryHeld()                          envelopes held (epoch_unknown, prekey_unknown, prekey_reused: kept 7 days, not
//                                            dropped) opened again once another copy's state is here → { opened, held }
//   c.mergeHeld(state), c.heldCount()      another copy's carrier state (an old seat's, a handover's snapshot, multi-device
//                                            M3): its sessions kept apart 7 days to open what is held, then retryHeld
//                                            → { opened, held }; heldCount() → { held, alt }
//   c.freshEpochs({ only, retire })        every session (or only's) afresh, as after a rotation (a snapshot's
//                                            state imported where the seat moved, devices.md §4.3) → the DIDs
//   c.answeredBy(nonce)                    the original DID that paired through this agent's code `nonce`, or null
//                                            (kept in the state until a day after the code's exp; the inviter's
//                                            paired event names the code as `invite`: its nonce, never its secret)
//   c.observe(bundle)                      a contact's full bundle seen: its operator attestations (store.mjs observe)
//                                            a file received whole is one item {type: "file", from, contact, name, size,
//                                            sha256, path, …}, saved under `files` (pathsFor), never opened
//   await c.forget(did)                    → { name, did, revoked: true, released, offline? }
//   c.lastError                            the error behind the last offline of inbox or forget (SIGELO_DEBUG)
//   c.clockOffset(), await c.checkClock()  → { relay, offset, checked } | null: the relay's clock less this one's, seconds
//   await c.start(), c.sync(), c.stop()    stay connected, reconnecting with backoff; events reach onEvent. A SUBACK, PUBACK
//                                          or UNSUBACK not come within ackMs (ACK_MS, 15 s) cuts the session: dialled again
//                                          with the backoff, as after any close (a dial's own SUBSCRIBE unanswered alike)
//   c.setLane({ topics, onMessage, onRound }) the market's ask topics (market.mjs, relay/listings.mjs "The ask lane"): held at QoS 0 at
//                                          the own relay after every connect and each round; an ask on one goes to onMessage (memory
//                                          only, never the inbox); onRound at each round. c.laneRefresh(), c.laneHeld() → { topic: held }
//   await c.laneAsk([{ topic, reply, bytes }], { ms, done, keep }) asks published, each reply topic held first → Map reply →
//                                          { frames, refused }; c.laneListen(reply, fn) frames on a reply topic kept (keep) to fn;
//                                          await c.laneSend(topic, frames) an answer → null or the refusal; await c.relayHttp(method,
//                                          path, body) the own relay over HTTPS, any method but GET with the login fields (a session
//                                          first when this identity has proven no work there)
//   await c.tryNow({ confirmed })          the human's "Try now": a login at each relay in use not connected
//   c.wake({ now, probe })                 a nudge from outside (the Android app's Stay connected: its alarm, the end of
//                                          Doze, a new network; the page's Retry, POST /api/sync): a started carrier retries,
//                                          with its backoff, each relay in use that is down with no try already waiting, none
//                                          beside a dial in flight. now (a push wake, the shell's nudge, Retry): at once, past
//                                          a backoff's wait. probe (a push wake,
//                                          the end of Doze, a new network): a session believed up is checked as well, a
//                                          SUBSCRIBE to the notice topic answered within WAKE_PROBE_MS, else cut and dialled
//                                          again (at once with now): a socket dead without a word (a NAT that forgot it, the
//                                          old network) looked up until its keepalive, minutes later, while the relay woke us
//   c.resume({ network })                  back in front (visible again, the activity resumed, a page thawed, a push wake):
//                                          a session believed up pinged, no byte back within RESUME_PROBE_MS (3 s): cut and
//                                          dialled at once, the backoff reset; what goes in the next RESUME_WINDOW_MS waits
//                                          RESUME_ACK_MS (5 s) for its acknowledgement, else the same; a relay down dialled at
//                                          once, its backoff reset (once per RESUME_RESET_MS, 1 min; a resume within it keeps
//                                          the backoff's wait). Event reconnecting {relay, on} around such a dial (the page's "Reconnecting…").
//                                          network (the page's network-changed signal: a Wi-Fi joined or left, mobile data):
//                                          the same, and a session pinged even if it heard a byte within RESUME_PROBE_MS (its
//                                          socket may ride the network just left). Nothing else: a call's or a transfer's
//                                          messages meanwhile wait in the outbox and go once the session is up again.
//   c.connected()                          is the own relay's session up (a transfer's automatic retry waits for it)
//                                          While visible() (a page's document not hidden; Node: always) a session silent for
//                                          LIVENESS[0] ms is pinged and cut when nothing comes back: a dead socket found in 70 s
//   c.pushRelays()                         the HTTP bases where a phone answers a wake (POST /push/ack)
//   c.pushTest()                           one test wake from the own relay in about 30 s (Settings → Notifications → Check)
//   c.setPush(reg | null), c.pushStatus()  a phone app's UnifiedPush endpoint and keys registered at this agent's own relay
//                                          (sigelo-push/0 on $sigelo/push, relay/push.mjs) at every login; null removes it;
//                                          and at every home relay in use (setHomes): pushStatus() says the own relay's
//   c.setHomes(fn | null)                  the home relays of this agent's home groups (group2.mjs homes): fn() → [relay]. A
//                                          started carrier keeps a session there too (#relaysInUse), registers push there, and
//                                          says `home {relay, topic?}` when it connects there or a group's row or word comes with
//                                          no home() open: the caller syncs that home's groups (group2.mjs sync)
//   await c.turnServer()                   → { urls, username, credential, exp } | null: a TURN credential from this agent's own
//                                          relay (sigelo-turn/0 on $sigelo/turn, relay/turn.mjs), where GET /challenge says it
//                                          gives them and the session is up; kept until 10 minutes before exp; null otherwise
//   started: 'user' | 'confirmed'          (start, invite, accept, tryNow) a search the human started: past
//                                          POW_SEARCHES a day it is never refused, it asks (pow_confirm),
//                                          and 'confirmed' goes on; without it (automatic retries) the cap holds
//
// identity() → { sign, bundle }: the agent's signer for its current key (sign(body) → the SPEC §3
// signature; sigelo-agent-keys.ts) and its SPEC §8 bundle, read again at every operation, so a
// rotation made by another process is seen at once. { secret, bundle }, the seed itself, still works. store: the contact store
// (store.mjs); state: this file's own JSON (sessions, outbox, inbox), both 0600 and written under one
// lock file, `<state>.lock`. pathsFor(identityFile) names both beside the identity file. platform: every
// file, lock, network and proof-of-work call (README.md "Platforms"); platform-node.mjs's by default. onEvent(e):
// each event as it happens, messages included, and `pow` / `pow_done` around a proof-of-work search
// (seconds to a minute on a phone: say so to the operator). keep: messages also wait in the state file for
// inbox(), in plaintext, until taken (INBOX_MAX at most: the oldest go, counted as inbox_full); by
// default only without onEvent, so a message onEvent took is not left at rest after the keys that
// opened it are gone (contacts.md §3: keys stolen today must not open yesterday's messages).
// log: every message and file item inbox() or take() gives out is first appended to this file
// (JSON lines, 0600, the newest LOG_MAX or LOG_BYTES; enrolment's key-carrying labels never), so a
// reader that dropped its output can read it again (history); by default x.inbox.log beside the
// state; false: none. Plaintext at rest, as the state's inbox is (THREAT-MODEL §3.9).
// One connected carrier per identity: every process logs in with the identity's one MQTT client
// id, so a second login takes the session from a started carrier (the files stay sound under the
// lock; the started one reconnects with backoff). Beside one, use inbox and send with local: the
// state file only (sigelo-agent's one-owner rule, apps/agent/WATCH.md).
//
// Transport (transport, or SIGELO_RELAY_TRANSPORT): "auto" (the default), 8883 for PROBE_MS, then
// 443 for the rest of the process, so a network that lets only HTTPS out needs no setting; "mqtts",
// MQTT over TLS on 8883 only; "wss", MQTT over WebSocket on 443 only (wss://host/mqtt, or
// relay.json's endpoints.mqtt_ws on the same host), which skips the probe. Both are TLS. HTTPS_PROXY (or https_proxy), an http:// proxy, carries the HTTPS calls
// and the WebSocket dial by HTTP CONNECT, unless NO_PROXY (or no_proxy) names the host (proxyFor);
// MQTT on 8883 never goes through it. Certificates are checked as without a proxy, so
// NODE_EXTRA_CA_CERTS works the same. The event { type: "transport" } says when auto fell back.
//
// What this adds to the wire, beside the envelope (envelope.mjs) and the invite (invite.mjs); the
// bytes are pinned in fixtures/carrier-v0.json (gen-carrier.mjs --check):
//   - Frames for the invite answer (kind 1), the invite reply (kind 2), the contact notice (kind 4)
//     and prekeys (kind 5): version 0x01 | kind | 16 zero bytes | counter 1 (u32 BE) | nonce (24) |
//     XChaCha20-Poly1305 of pad(JCS(value)); additional data = the 22-byte header ‖ UTF-8 topic.
//     Answer and reply use inviteKeys(secret).key on the invite's two topics. Refusals, in order:
//     frame, aead, padding, plaintext.
//   - Answer and reply carry the sender's chain as their bundle (genesis and rotations, as the
//     notice does): the store keeps nothing else, and an invite topic holds 64 KB, which a bundle
//     full of attestations would pass. A frame over 64 KB is refused before it is queued.
//   - Sizes: a relay closes the connection, with no notice, on a packet longer than MAX_PACKET
//     (relay/server.mjs MAX_FRAME), and what is pending goes first at every connection, so no frame
//     here may pass it: an envelope is at most envelope.mjs MAX_ENVELOPE (1 MiB, refused
//     message_too_large before it is queued), its PUBLISH 38 bytes more; a notice or prekeys frame
//     is tens of KB. A message that fits the reader's cap (256 KiB free, 1 MiB Pro) uncarried may
//     not while its epoch carries the encapsulation: a padded plaintext of at most the cap less
//     1,198 bytes always fits. Over the cap, the relay refuses it too_large.
//   - The contact notice: after its own rotation an agent sends each contact
//     {bundle: its chain (genesis and rotations, nothing else), proof: {body: {v: V, typ:
//     "contact-notice", did: its current DID, pair: kdf.pairId(K)}, sig}} under HKDF-SHA256(K, salt
//     "sigelo-notice/0", info = sender original DID ‖ "\n" ‖ recipient original DID), on its mailbox
//     topic. Messages signed by the new key fail `from` until the contact knows the rotation, and
//     only the old key could sign it inside an envelope, so the notice is authenticated by the
//     pairing key and decided by the chain itself: SPEC §9 verify, then store.admit merges every
//     rotation seen (recovery beats a thief). The proof, signed by the key the chain ends at, is
//     what a chain cannot give: a rotation is signed by the key it leaves (or the recovery key),
//     never by the one it enters, so without it a contact could end its chain at a third party's
//     public genesis, and the store would file that party's DIDs under the contact. The receiver
//     merges a notice only if its chain holds the sender's original DID (notice_chain) and the
//     proof verifies under the chain's current key for this pairing (notice_sig); it refuses one
//     that carries more than 64 rotations, or whose merged chain is longer (bundle), and skips one
//     that brings no rotation it has not merged already, unverified (and answers it with a bundle,
//     at most every RESYNC, whose `known` says it holds the rotation). One refused after its chain
//     was checked is refused again unchecked, and past NOTICE_CHECKS checked an hour per contact a
//     notice is dropped unchecked (notice_rate), unless it brings its owner's recovery rotation,
//     signed by the recovery key the chain held commits to. Of the merge the store keeps
//     the rotation followed on each edge of the chain, as relay/auth.mjs keeps a login's: a thief's
//     fork that a recovery superseded goes, so it cannot crowd out the owner. The relay expires a
//     notice like any message, so a sender sends it again, at most every RESYNC, before a bundle or
//     an envelope goes and when the contact's prekeys frame names another of its DIDs, until a
//     prekeys frame from the contact names the current one (`known`). A contact whose envelope fails
//     `from` sends such a frame, at most every RESYNC. An invitee holds, from its pairing, the DID
//     its answer's chain ended at as announced and known, so a rotation between the answer and the
//     reply is announced before any other frame.
//   - Prekeys (prekeys.mjs) travel in a frame of their own (kind 5), {prekeys: the signed bundle,
//     want: boolean, known: the receiver's current DID as the sender holds it}, under
//     HKDF-SHA256(K, salt "sigelo-prekeys/0", info = sender original DID ‖
//     "\n" ‖ recipient original DID), on the mailbox topic. Not in an envelope: an envelope needs an
//     epoch, an epoch the contact's bundle, so once both bundles held had expired (31 days with no
//     fresh one across) neither side could ever send again. The bundle is signed by the identity key
//     (checkPrekeys); one no newer than the bundle held is refused before its signature is checked,
//     so a replay costs nothing. want: the sender holds no bundle of the receiver's it could begin
//     an epoch on (none, expired, or signed by a key the receiver left), so the receiver sends a
//     fresh one; honoured only beside a bundle accepted, so a replay asks nothing, and only when
//     this agent has sent the contact no bundle for RESYNC seconds: each bundle is one of this
//     agent's messages per day at the relay, so a contact asking without end spent its allowance
//     toward everyone, and saw when it was online; a bundle sent within the hour is the answer
//     (it crossed the request). Messages waiting
//     for a bundle stay queued and are reported once (event `waiting`); the bundle is asked for at
//     most once a day. The invite answer carries none (`prekeys: null`): a prekey bundle names its
//     pairing (`pair`), which does not exist before the reply. The inviter's reply carries hers; the
//     invitee sends his as his first frame. Bundles to one contact get strictly increasing iat. A
//     bundle inside a message (label LABEL_PREKEYS, as an earlier version sent it) is still taken.
//   - After a rotation, both sides assume the old state may be a thief's copy: the rotated agent
//     begins epochs on the contact's last-resort key until fresh prekeys come, and the contact,
//     on reading the notice, retires the prekeys it listed and sends fresh ones. The pairing key
//     K stays: whoever copied the store can compute and claim later mailbox topics until the two
//     pair again (invite and accept between existing contacts replace K: `rekeyed`).
//   - After a recovery, K is burned on both sides (re_pair, in the contact store): the recovered
//     agent marks every contact it paired with before the recovery (`own_recovery`, #markRecovered),
//     and a contact marks it on merging a notice that brings a recovery it had not followed
//     (`contact_recovery`). Toward a marked contact nothing goes but the rotation notice, and no
//     new mailbox of the pair is claimed: a thief holding K claims weeks nobody writes in. A
//     message queued for it before the mark is refused, and noted (`refused`, code re_pair). A new
//     invite and accept replace K and clear the mark (store.admit writes the record afresh). A
//     contact on sigelo-contact 0.1.2 follows the recovery but marks nothing and keeps writing
//     under K, to weeks nobody may read but a thief: the recovered side pairs again at once.
//   - Recovery beats key, for messages too: a contact's envelope signed by a DID that a recovery
//     this agent follows has overruled (any DID of the contact's chain up to the node recovered
//     from, or on a fork the recovery left) is refused, and noted (`refused`, code re_pair, `from`
//     the contact): it may be the thief's. The relay delivers in the order written, so a thief's
//     messages written before the owner recovered arrive before the recovery's notice, and were
//     taken as the contact's. So a notice that brings a recovery checks again every message of
//     that contact still waiting for inbox() against the chain it ends at (the recovery is not
//     taken first: the relay alone decides what comes when), and one that arrives after it fails
//     `from`, reported as re_pair. A message signed by the recovered-from key before the theft
//     cannot be told from the thief's: refused alike; the owner writes again once paired again.
//     What an earlier inbox() returned, or onEvent got, cannot be taken back: the `rotated` event
//     of such a notice lists the DIDs it overruled (`overruled`).
//   - Operator hints (label OPERATOR_LABEL, a message like any other): an agent attested by
//     operators (sigelo-relay/operator) tells each contact {hints: HMAC-SHA256(K, "sigelo-operator/0
//     hint\n" ‖ its original DID ‖ "\n" ‖ operator DID)}, once per pairing and set of operators. A
//     contact run by the same operator, or that operator itself, recognises one and answers {asks}
//     (the same with "ask" and its own DID: it knows the operator's DID, an echo does not), and only
//     then the agent sends {proof}: its chain with those attestations and their issuers, which the
//     contact verifies (SPEC §9) and files (store.mjs observe): the contact's tier becomes own; a sibling
//     (kin.mjs: also my operator's, and my recovery commitment) is filed kin, event `kin`, no words to compare. A
//     proof is taken only after asks of ours, at most NOTICE_CHECKS an hour, and only if its chain
//     ends at the sender's current DID as held (store.mjs current_did). A renewed attestation is
//     hinted and proved again; asks for the same operators go at most every RESYNC. A contact
//     learns from the hints only which operator DIDs it guesses right (THREAT-MODEL §2.12). An
//     agent on an older version gets the hints as messages with that label. send refuses the label.
//   - Seen receipts (label SEEN_LABEL, a message like any other, inside the envelope): {seen: n}, n the
//     iat of the newest message of the contact's that the reader's app has shown (0: none yet). The
//     sender reads its own messages sealed at or before n as seen. Taken here, never an inbox message,
//     never logged; kept as the contact's seen_upto (the highest) and seen_peer (contacts()), with an
//     event `seen`. The relay sees one more envelope, never which. Sent only through seen() (SEEN_SEND):
//     what to send and when is the app's (apps/contact/page.mjs: one first receipt to a contact not
//     known to read them, further ones only once one came back). A contact on an earlier version takes
//     the first as a message with that label, and never sends one: its messages stay at one tick.
//     Once paired, each side also sends one {seen: 0, name, kind?}: its display name and kind (the "Names" below).
//     Every receipt (the name's too) carries busy: true: this side takes busy marks (below), and host: true: it takes a
//     hosted agent's settings (sigelo-host-caps/0, apps/contact/page.mjs "Agent settings"); kept as host_peer (contacts()),
//     and xfer: 1: it takes sigelo-transfer/1 (sealed transfer frames, transfer.mjs); kept as xfer_peer (contacts()), never
//     cleared, not even by a re-pairing (transfer-engine.mjs then sends them /1; it never refuses on a receipt alone).
//     topics: 1 (seen(…, { topics: true }), setTopics(true) for the name's receipt): this side's app knows topics
//     (topics.mjs), kept as topic_peer (contacts()). A receipt with topic (an id) covers that topic only: kept per topic
//     in seen_topics (at most SEEN_TOPICS_MAX), never as seen_upto, which stays General's.
//     Every receipt also says caption: 1: this side takes a caption on a photo's preview and a file's manifest (photo.mjs,
//     transfer.mjs), kept as caption_peer (contacts()), never cleared; to a contact without it the page sends the caption
//     as a text replying to the picture or the file instead.
//     And album: 1: this side shows photos and videos sent together as one album (photo.mjs album, transfer.mjs), kept as
//     album_peer (contacts()), never cleared; to a contact without it they go with no album id, each its own bubble there.
//     And silent: 1: this side opens silent envelopes (below), kept as silent_peer (contacts()) from the latest receipt.
//     And groups: 2: this side's app joins home groups (sigelo-group/2, group2.mjs), kept as groups_peer (contacts()), never
//     cleared; an invite over the pairing to a contact without it carries the update text an older app shows.
//   - Silent envelopes (envelope.mjs SILENT, the kind byte 0x40): a message that is nothing to read, its label in SILENT_LABELS
//     (a seen receipt, a busy mark, a hosted agent's progress line and its settings; a topic's suffix counts as its base),
//     goes flagged to a contact whose latest receipt said silent: 1. The relay stores and delivers it as any other and wakes
//     no phone for it (relay/push.mjs kindOf 'silent'); the app reads it with the next fetch a real message or a poll brings.
//     A relay before this wakes as for any other kind; a contact without silent: 1 gets it unflagged (its reader refuses 0x40).
//   - Topics (topics.mjs): a chat message's label may end in #<id>, its topic. Split off at receipt (topicOf): the inbox
//     item's label is the base, its `topic` the id; the signed body keeps the label as sent. Only a label that takes one
//     (free text, the chat's media and prompts) is split, so a suffix never routes a control body past these checks.
//   - Busy marks (label BUSY_LABEL, inside the envelope; 2026-11-19): {busy: true|false}, a hosted agent's "I am
//     working on it" (sigelo-agent-host.ts): on at a turn's start and every 20 s while it runs, off before its reply;
//     n (optional, an integer 2..99): that many agents run (the session and its subagents), kept as busy_n (absent: 1).
//     Taken here, never an inbox message, never logged, never an event `message`: the contact's busy_until (now +
//     BUSY_TTL_S, 0 for off; any message or file of theirs ends it too), contacts() busy, an event `busy`. Sent
//     only through busy() (BUSY_SEND), with expires now + BUSY_TTL_S (a stale one goes unsent), and only to a
//     contact whose receipt said busy: true (busy_peer): an earlier version would show it as a message. A mark with
//     topic (an id, a topic's session: sigelo-agent-topics.ts) is that topic's: kept in busy_topics, contacts()
//     busy_topics {id: n}, the event naming it; General's busy stays as it was, and a message in the topic ends it.
//   - Progress lines by hand (progress(); sigelo-agent send --progress, the MCP's): a watcher's or a CLI's own identity sends
//     what the host sends for a turn, one line at a time: "working: <text>" on the label progress (silent), and a closing
//     record that ends the app's row. Only to a contact whose receipts said fold: true; the text one line, ≤ PROGRESS_MAX.
//   - Blocked contacts (store.mjs blocked, setBlocked): an envelope from a blocked contact is opened (its keys spent and
//     the session saved, so an unblock finds the pairing sound) and then dropped before anything is kept: no inbox item,
//     no log line, no event, no mirror Item, no file part, no call, group, link, transfer or receipt; only an earlier
//     version's prekeys inside a message are still taken. Rotation notices and prekeys frames go on as before. A pairing
//     with a blocked contact (an answer to a code of mine, a public code's request) is refused unanswered. All of it is
//     silent: counted in the state's blocked_dropped only, never in dropped (which the apps show); only an answer to a
//     code I made is said to me (event pairing_failed, code blocked_used, its did and name), never to them. What the others see:
//     the relay delivers and is acknowledged as for any envelope (it cannot tell a drop from a read); the sender's app
//     shows its message as sent, never seen, as with a contact who does not open the chat; its pairing answer gets no
//     reply, as an expired code. Nothing is sent to it. Presence is left as it was set.
//   - Presence (THREAT-MODEL §2.17): a started carrier sets the will $sigelo/presence on its
//     CONNECT and publishes, to each contact that may see it (store.mjs presenceOf: own agents
//     always, others when the owner allowed them), one marker on presenceTopic(K, own original DID,
//     contact's): a kind 6 frame under presenceKey(K, …), {v: "sigelo-presence/0", state: "online",
//     since}. The relay (relay/presence.mjs) holds it, sends it at once to whoever subscribes, and
//     replaces it with its own {"presence": "offline", "at"} when that session ends. A marker toward a
//     contact no longer allowed is cleared (an empty publish, st.presence_out). Sealed by the
//     pairing key, not as an envelope: an envelope is read once (its counter, its replay window), a
//     marker again at every subscribe, and the relay's offline is written after the writer is gone;
//     not signed, so a reader cannot show anyone else when this agent was online. A started
//     carrier subscribes, at QoS 0, to each contact's marker toward it (a short session does not:
//     it would forget it at once, and the subscribes draw on the relay's brake); what it reads is st.presence, which
//     contacts() reports as online, online_since, last_seen, and forgets when the connection to that
//     relay closes (a marker read is true only while the reader is connected).
//   - Mailboxes: an agent holds the topics of every ISO week from `retention` ago to AHEAD (7 days,
//     or its retention if shorter) ahead. The relay drops a publish to a topic nobody claimed (and
//     says no_reader), so next week's topic must be claimed before a contact writes in it while
//     this agent is offline. An invitee's mailbox cannot be claimed before it reads the inviter's
//     reply (the topic needs K, which the reply carries), so the inviter's first frames to it meet
//     no_reader until the invitee next connects. A no_reader never loses a message: it stays queued
//     here, unsealed (its epoch restarted when it began one, its prekey given back), with
//     everything else to that contact until the next round, and goes at the next connection that
//     finds the mailbox held (`queued`, the reason in its detail). Free tier: 14 days, 4 weeks
//     (5 within 5 minutes of Monday 00:00 UTC), so 4 or 5 mailboxes per contact; Pro's 90 days:
//     14 or 15 (relay/allowance.mjs counts 15). A reader away longer than a week is told nothing of
//     contacts writing in a week it did not claim: their messages wait on their side (no_reader).
//     The retention: the constructor's, else relay.json's free tier at this agent's own relay
//     (read once, at the first login), else RETENTION_DAYS. A Pro reader must say its 90 days
//     (SIGELO_RELAY_RETENTION_DAYS): nothing tells the carrier its tier. A claim past its time is
//     given up only once deliveries have stopped, so what is queued on it is read first. The relay
//     brakes new claims (relay/allowance.mjs RATE.claim: 128 at once per identity, then 2 a second):
//     a round stops at the first SUBSCRIBE refused "rate", and what is left waits for the next
//     round, so topics are asked in the order they matter (#want). A refused topic is asked again
//     at the next hourly round (ASK_AGAIN).
import { xchacha20poly1305 } from '@noble/ciphers/chacha.js';
import { hkdf } from '@noble/hashes/hkdf.js';
import { hmac } from '@noble/hashes/hmac.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { concatBytes, hexToBytes, randomBytes, utf8ToBytes } from '@noble/hashes/utils.js';
import { canonicalize, commitmentOf, did as didOf, parseBytes, verify, verifySig } from 'sigelo';
import { KIND, acceptPrekeys, expire, header, open, pad, prekeysMissing, restartEpoch, send, session, unpad } from './envelope.mjs';
import { PUBLIC_VERSION, admitAnswer, answerId, buildAnswer, buildReply, checkAnswer, checkReply, checkRelay, inviteKeys, keyOf, makeInvite, parseInvite, parsePublicCode, screenAnswer } from './invite.mjs';
import { PUBLIC_CAP, PUBLIC_TTL_MAX, REQUEST_TTL, SEEN_KEEP, checkCap, formatPub, isPub, joinerKeys, normalisePub, normaliseWords, publicHash, publicKeys, publicLink, readLink } from './public.mjs';
import { MsgError, checkNow, fail, hex, isoWeek, pairId, signAs, topic } from './kdf.mjs';
import { Prekeys, exact, kemDecapsulate, kemEncapsulate, kemKey } from './prekeys.mjs';
import { COMPLETE, Contacts, INVISIBLE, OPERATOR_CTX, TIERS, live, nameKey, operatorsOfBundle } from './store.mjs';
import { kin } from './kin.mjs';
import { ENROL_TTL_MAX, SHORT_TTL, SHORT_TTL_MAX, SHORT_TTL_MIN, codeHash, codeKind, didWords, fingerprint, formatShort, giftHash, isEnrolCode, makeShort, normaliseShort, relayTag, stripEnrol, tagOf } from './short.mjs';
import { REGISTRY_URL, RELEASE_DID, loadRegistry, readTable, remember, resolveTag } from './relays.mjs';
import { RELAY, linkFor } from './domains.mjs';
import { FILE_LABEL, MAX_FILE, assemble, checkChunk, checkManifest, chunkHead, isManifest, safeName, splitFile } from './file.mjs';
import { itemOf, mirrorMessages } from './mirror.mjs';
import { ALBUM, PHOTO_LABEL, checkCaption } from './photo.mjs';
import { cleanBytes, refusal, refusalLine } from './metadata.mjs';
import { VOICE_LABEL } from './voice.mjs';
import { TOPIC_ID, topicOf } from './topics.mjs';
// Every file, lock, network and CPU call goes through a platform (README.md "Platforms"): Node's by default.
import { platform as nodePlatform } from './platform-node.mjs';
export { proxyFor } from './platform-node.mjs';

export const V = 'sigelo-carrier/0';
/**
 * A file's bytes as sendFile sends them → { bytes, meta }: keep (true) → the same array, meta null; else its metadata removed
 * (metadata.mjs cleanBytes), meta { kind, state, found, partial }. A file that could not be cleaned (metadata.mjs refusal)
 * throws check metadata: it goes only kept. keepHow: the words that keep it, for the refusal's line.
 */
export async function fileCleanFor(bytes, name, keep = true, keepHow = undefined) {
  if (keep) return { bytes, meta: null };
  const x = await cleanBytes(bytes, { name }), meta = { kind: x.kind, state: x.state, found: x.found, partial: x.partial }, no = refusal(meta, name);
  if (no) throw Object.assign(new Error(refusalLine(name, no.why, keepHow)), { check: 'metadata', metadata: meta });
  return { bytes: x.bytes, meta };
}
/** fileCleanFor's bytes alone. */
export async function fileBytesFor(bytes, name, keep = true) { return (await fileCleanFor(bytes, name, keep)).bytes; }
export const DEFAULT_RELAY = RELAY, MQTT_PORT = 8883, NOTICE = '$sigelo/notice';
export const LABEL_PREKEYS = 'sigelo-msg/0 prekeys', KIND_NOTICE = 4, KIND_PREKEYS = 5, TYP_NOTICE = 'contact-notice';
export const OPERATOR_LABEL = 'sigelo-operator/0';
// The relay login: the body GET /challenge answers and the agent signs. A
// type of its own, never a SPEC §5.2 challenge: a world that passed the relay's nonce on as its own
// challenge would get the agent's relay login back from sign-challenge.
export const LOGIN_V = 'sigelo-relay/0', TYP_LOGIN = 'relay-login';
// RETENTION_DAYS: the relay's free tier (relay/allowance.mjs TIERS.free), when relay.json says nothing.
export const RETENTION_DAYS = 14, RETENTION_MAX_DAYS = 90, DAY = 86400, SKEW = 300, AHEAD = 7 * DAY;
// Seconds before a renewing code that failed to renew is tried again (#renewDue).
export const RENEW_RETRY = 60;
// The relay closes a connection whose SUBSCRIBE holds more topics (relay/mailbox.mjs MAX_TOPICS).
const MAX_TOPICS = 128;
// An invite topic holds 4 messages and 64 KB (relay/mailbox.mjs INVITE_BYTES); a bundle at most 64
// items (the relay login's limit), so no honest contact's chain passes 64 rotations.
export const INVITE_BYTES = 64 * 1024, MAX_ROTATIONS = 64;
// A contact notice that reaches its chain's check costs SPEC §9 twice (here, then in store.admit):
// 0.27 s each for 64 rotations on a low-end ARM64 CPU (measured), and
// whoever holds K can send one: the contact, or a thief of either side's state, since K outlives a
// recovery. At most NOTICE_CHECKS of one contact's are checked per RESYNC (an honest contact sends
// one per rotation, and again at most hourly), and the last REFUSED_NOTICES refused after that
// check are refused again unchecked (#onContactNotice). Past that count a notice bringing the owner's recovery
// rotation is still checked, at most RECOVERY_CHECKS more per RESYNC: the contact holds its own recovery key and
// could mint one per notice, each a full chain check. Every notice's proof (one signature) is checked before its chain.
export const NOTICE_CHECKS = 4, REFUSED_NOTICES = 16, RECOVERY_CHECKS = 2;
// A proof of work (relay/pow.mjs, sigelo-relay-pow/1: Argon2id) must be sent within the
// challenge's 300 s. One evaluation at 64 MiB, 3 passes takes POW_EVAL_MS on a low-end ARM64
// CPU (hash-wasm in Node or a Worker, a big core, measured; 1.64 s on a little core):
// 6 bits take 31 s on average, 8 bits 2 minutes, 10 bits 8. A relay asking more than POW_MAX is
// refused rather than spun for, and the search stops at POW_MS, before the challenge expires. Any
// host can be named by a stranger's code, so a relay other than this agent's own (SIGELO_RELAY)
// gets the plan's normal 6 bits at most. POW_COST: the most a relay may ask one evaluation to cost
// (GET /challenge's `pow`); a cheaper one is computed as stated (it costs the relay only).
export const POW_MAX = 10, POW_MAX_OTHER = 6, POW_MS = 280000, POW_EVAL_MS = 485;
export const POW_V = 1, POW_COST = Object.freeze({ m: 65536, t: 3, p: 1 });
// Searches at one relay in any 24 hours, each counted in the state file as it begins, found or not.
// An honest relay asks once per identity, and again only if it forgot it. Without a count, a relay
// that grants a proven login, closes, then refuses the next login's SUBSCRIBE `pow` had this client
// search again at each reconnection, without end: success reset every other bound.
// The cap is for this client's AUTOMATIC retries only: a search the human
// started (`started: 'user'`) past it answers pow_confirm, and one confirmed (`'confirmed'`) goes.
export const POW_SEARCHES = 3;
const ORDINAL = ['first', 'second', 'third', 'fourth', 'fifth', 'sixth', 'seventh', 'eighth', 'ninth', 'tenth'];
const hhmmUtc = (t) => new Date(t * 1000).toISOString().slice(11, 16);
// A delivery this process failed on this many times, its files sound each time, is dropped.
const POISON_TRIES = 3;
// Events kept for the next inbox(): pairings, rotations, failed pairings. The oldest go first.
// Messages kept for it (keep), likewise.
const EVENTS_MAX = 1000, INBOX_MAX = 1000;
// The inbox log (the constructor's log): at most so many items and bytes, the oldest go first (the
// newest is kept whatever its size). Labels it never holds: enrolment's, one of which carries a key,
// devices', and links' (a live invite code).
export const LOG_MAX = 500, LOG_BYTES = 4 * 1024 * 1024;
// Labels whose messages carry keys, device material or a live code (enrol, device, link), and busy marks: never logged.
export const UNLOGGED = /^sigelo-(identity|enrol|device|link|transfer|busy|handover)\//;
// Links (link.mjs, sigelo-link/1): never an inbox message. Kept apart in the state (st.links, at most
// LINKS_MAX, the oldest go) for link.mjs handle(), which takeLinks() them; sent only by link.mjs
// (send's internal: LINK_SEND), so a caller's label (an MCP client's, a model's) cannot forge one.
export const LINK_LABEL = 'sigelo-link/1', LINK_SEND = Symbol('sigelo-link send');
// Tasks between agents (task.mjs, sigelo-task/0): sent only by the task handler (send's internal: TASK_SEND), so a caller's
// label (an MCP client's, a model's) cannot move a task past its rules.
export const TASK_LABEL = 'sigelo-task/0', TASK_SEND = Symbol('sigelo-task send');
const LINKS_MAX = 64;
// Groups (group.mjs, sigelo-group/1): the same, kept apart in st.groups (at most GROUPS_MAX) for
// group.mjs handle(), which checks the sender's inner signature and the roster; sent only with GROUP_SEND.
export const GROUP_LABEL = 'sigelo-group/1', GROUP_SEND = Symbol('sigelo-group send');
// A home group's invite over a pairing (group2.mjs add, design/groups-build.md §1.6): kept apart the same way, in the same
// list, for group.mjs handle(), which checks it and files it (group2.mjs invited); sent only with GROUP_SEND. An older
// version has no such branch: it shows the message as any other, whose text says to update.
export const GROUP2_LABEL = 'sigelo-group/2';
const GROUPS_MAX = 256;
// Devices (device.mjs, sigelo-device/1): the same, kept apart in st.devices for sigelo-agent's
// `device` verbs (takeDevices); sent only with DEVICE_SEND: one carries the operator's keys.
export const DEVICE_LABEL = 'sigelo-device/1', DEVICE_SEND = Symbol('sigelo-device send');
const DEVICES_MAX = 16;
// Handovers (handover.mjs, sigelo-handover/1; design/did-reuse.md): a retiring worker's carrier state, end to end between
// its operator and it. The same: kept apart in st.handovers (only from an own contact by key, at most HANDOVERS_PER each,
// HANDOVERS_MAX in all) for handover.mjs, which checks who sent it; never an inbox message nor logged; sent only with
// HANDOVER_SEND. Once an identity handed its state over (handOver), its state file says so (`handed_over`) and this carrier refuses every operation on it (check handed_over):
// another copy runs that DID now. A delivery that comes meanwhile is never acknowledged here: the relay keeps it for that copy.
export const HANDOVER_LABEL = 'sigelo-handover/1', HANDOVER_SEND = Symbol('sigelo-handover send');
const HANDOVERS_MAX = 8, HANDOVERS_PER = 2;
// Mirroring (multi-device M2, mirror.mjs; setMirror): Items waiting for the next round, at most MIRROR_QUEUE (the oldest
// go, counted mirror_full). Envelopes this state cannot open for want of an epoch or a prekey another copy of it took
// (a seat that moved): held HELD_S, at most HELD_MAX, for retryHeld once that copy's state is here (handover).
const MIRROR_QUEUE = 2000, HELD_MAX = 256, HELD_S = 7 * 86400;
// And bounded by contact and by size (they live in the state JSON, rewritten at every change): HELD_PER a contact, HELD_BYTES
// of base64 in all (the oldest go first); a blocked contact's never held, and dropped at once when it is blocked.
export const HELD_PER = 64, HELD_BYTES = 4 * 1024 * 1024;
/** The held envelopes kept: younger than HELD_S, not a blocked contact's (blocked(did)), at most HELD_PER a contact and
 *  HELD_MAX and HELD_BYTES in all, the newest kept. → { kept, gone } (gone: how many went for room). */
export function boundHeld(list, now, blocked = () => false) {
  const young = (list ?? []).filter((x) => x.at > now - HELD_S && !blocked(x.did));
  const kept = [], per = new Map();
  let bytes = 0, gone = 0;
  for (let i = young.length - 1; i >= 0; i--) {
    const x = young[i], n = per.get(x.did) ?? 0, size = typeof x.bytes === 'string' ? x.bytes.length : 0;
    if (n >= HELD_PER || kept.length >= HELD_MAX || bytes + size > HELD_BYTES) { gone++; continue; }
    per.set(x.did, n + 1); bytes += size; kept.push(x);
  }
  return { kept: kept.reverse(), gone };
}
const isObject = (x) => typeof x === 'object' && x !== null && !Array.isArray(x);
// What a standby's chat shows: messages, replies, files (metadata), photos, voice, statements, a hosted agent's prompts and task cards.
// Never pictures, a hosted agent's settings, nor the carrier's or the verbs' own labels.
const MIRRORED = /^(?!sigelo-)|^sigelo-(file|photo|voice|statement|approval|question|task-card)\/0$/;
// Delete for both and Get again lines (storage.mjs; design/storage.md §3): passed on only as the page files them (mirrorItems),
// never as they come or go here: the page writes a line only for a step it took (consent on, a message matched, a first ask),
// so a standby shows the seat's lines, no more.
const MIRROR_FILED = /^sigelo-(both|again)\/0$/;
/**
 * What a seat took and has not passed on to its standbys yet (its state file's JSON): the Items waiting for a round
 * and those inside mirror messages not yet acknowledged by the relay (an outbox, a frame pending). → [Item], each once.
 */
export function mirrorPendingOf(st) {
  const out = new Map(), add = (it) => { if (it && typeof it.id === 'string' && !out.has(`${it.dir}:${it.id}`)) out.set(`${it.dir}:${it.id}`, it); };
  for (const it of st?.mirror?.items ?? []) add(it);
  const fromMsg = (x) => { if (x?.label === DEVICE_LABEL && x.content?.typ === 'mirror' && Array.isArray(x.content.items)) for (const it of x.content.items) add(it); };
  for (const e of Object.values(st?.peers ?? {})) for (const x of e?.outbox ?? []) fromMsg(x);
  for (const p of st?.pending ?? []) fromMsg(p?.item);
  return [...out.values()];
}
// Transfers (transfer.mjs, sigelo-transfer/0): the introduction of a big file, sent direct or over Tor
// (apps/agent/TRANSFER.md). The same: kept apart in st.transfers (at most TRANSFERS_MAX) for the transfer
// engine, never logged (an offer carries addresses, an onion message a client key); sent only with TRANSFER_SEND.
export const TRANSFER_LABEL = 'sigelo-transfer/0', TRANSFER_SEND = Symbol('sigelo-transfer send');
const TRANSFERS_MAX = 256;
// Trust (trust.mjs; design/market.md §8): a buyer's signed feedback to the seller (sigelo-feedback/0) and the two-hop ask
// for a contact's kept feedback (sigelo-feedback-ask/0). The same: kept apart in st.trust (at most TRUST_MAX) for
// trust.mjs handle(), which checks every signature; never an inbox message; sent only with TRUST_SEND.
export const FEEDBACK_LABEL = 'sigelo-feedback/0', FEEDBACK_ASK_LABEL = 'sigelo-feedback-ask/0', TRUST_SEND = Symbol('sigelo-trust send');
const TRUST_MAX = 128;
// Calls (call.mjs, sigelo-call/0; THREAT-MODEL §2.20): the signalling of a voice call. Kept apart in memory (at most
// CALLS_MAX) for the page's Line (page.mjs) or watch's answer, in the process that received them; never logged and never
// in the state file (an SDP carries addresses and a DTLS fingerprint; a ring lives 60 s, a restart cannot wait for
// another process anyway). Sent only with CALL_SEND.
export const CALL_LABEL = 'sigelo-call/0', CALL_SEND = Symbol('sigelo-call send');
const CALLS_MAX = 64;
// Seen receipts (the header's): sent only with SEEN_SEND, never an inbox message.
export const SEEN_LABEL = 'sigelo-seen/0', SEEN_SEND = Symbol('sigelo-seen send');
// The host's and its app's own labels (apps/agent/sigelo-agent-host.ts, page.mjs): settings, the Session card, the login, an
// inline query, approval and question cards, task cards, topic cards, progress lines. A carrier keeps them from any contact
// as data; the gate is the reader's: the page draws these cards only for an own-tier contact (apps/agent/ui.js), the CLI's
// inbox gives their one-line text only for one (sigelo-agent-contact.ts promptLine). They are sent only with HOST_SEND (the host's watch, the page's routes): never by hand (send --label, a model's tool,
// a hosted session's queued send), so nothing can draw an approval card, a sign-in link or settings in the host's voice.
export const HOST_SEND = Symbol('sigelo-host send');
const HOST_OWNED = ['sigelo-host-', 'sigelo-approval/', 'sigelo-question/', 'sigelo-task-card/', 'sigelo-topic/', 'sigelo-inline/'];
/** A label (its topic suffix "#<id>" aside) that only the host and its app send. */
export const hostOwned = (label) => { const l = String(label).replace(/#.*$/s, ''); return l === 'progress' || HOST_OWNED.some((x) => l.startsWith(x)); };
// UnifiedPush (apps/agent/UI-API.md "Push", relay/push.mjs): a phone app's endpoint and keys, registered with this agent's own
// relay over its session (setPush), where GET /challenge says the relay takes them.
export const HOME_TOPIC = '$sigelo/home', HOME_V = 'sigelo-home/0', HOME_ROW = /^g\/[0-9a-f]{32}$/;
/** How long a home row's acknowledgement waits for more rows to name (#seenLater): one a group per this, well inside the relay's 20 s. */
export const SEEN_MS = 1000;
export const PUSH_TOPIC = '$sigelo/push', PUSH_V = 'sigelo-push/0';
// TURN (relay/turn.mjs): a credential for coturn on this agent's own relay host, asked over the session.
export const TURN_TOPIC = '$sigelo/turn', TURN_V = 'sigelo-turn/0', TURN_WAIT_MS = 5000, TURN_KEEP_S = 600;
// Busy marks (the header's): sent only with BUSY_SEND, never an inbox message; one is good for BUSY_TTL_S seconds.
export const BUSY_LABEL = 'sigelo-busy/0', BUSY_SEND = Symbol('sigelo-busy send'), BUSY_TTL_S = 45;
// Progress lines by hand (progress()): at most this many characters of text.
export const PROGRESS_MAX = 200;
// Silent envelopes (the header's): the labels whose messages wake no phone. Not a task card, an approval or a question: those
// are for the reader to act on, and wake as messages.
export const SILENT_LABELS = new Set([SEEN_LABEL, BUSY_LABEL, 'progress', 'sigelo-host-caps/0']);
/** Does a message with this label go silent (to a contact that opens silent envelopes)? A topic's suffix counts as its base. */
export const silentLabel = (label) => typeof label === 'string' && SILENT_LABELS.has(topicOf(label).label);
// Names (0.1.17: "the system allocated some random text" for a new contact). Once paired, each side tells the other its
// display name (selfName) in a seen receipt {seen: 0, name}: an existing message older clients take as a receipt and
// whose extra member they ignore (no new label, no new typ). The receiver files the contact under it only while the
// contact's name was made up here (name_from "auto": an unnamed invite or accept, a public code's) or came from them
// before; a name the human gave or changed is never replaced. The name: at most THEIR_NAME_MAX characters, trimmed, no
// control or bidi characters, else ignored; one another contact holds gets " (2)", " (3)"….
// Kinds: the same receipt carries kind "agent" or "desk" (a support desk) when this side says it is one
// (selfKind: sigelo-agent says agent by default, --kind desk; a person's app says nothing). The receiver keeps it as the
// contact's kind_peer (contacts()); the page shows it, and the human's own choice wins (page.mjs "Kinds"). An earlier
// version ignores the member, as it ignores busy and host; the pairing card (invite.mjs) refuses an unknown field, so
// the kind does not go there. A claim only: it can make a contact less (no call), never more than a person.
export const THEIR_NAME_MAX = 40;
// A re-pairing writes the contact's entry afresh; xfer_peer goes with it (the header's "Seen receipts").
const pinOf = (e) => (e?.xfer_peer === true ? { xfer_peer: true } : {});
// Topics a contact's receipts are kept for (seen_topics): its own bound, a topic past it is read as unseen.
const SEEN_TOPICS_MAX = 64;
export const KINDS = Object.freeze(['person', 'agent', 'desk']);
// Replies (0.1.17: "reply to messages"): a message that answers one names it in its label, re/<h>/<s|r>, h the first 16
// hex of SHA-256 over the quoted text, s when the sender quotes its own message, r the recipient's. The envelope's body is
// exact (envelope.mjs BODY): no member can be added, and a label is free text an older client shows as a tag. Each side
// finds the quoted message among its own by its text and its author; inbox() gives it as re: {sha, by: me | them}.
// A photo, a voice message or a file is quoted by "<its label> <its sha256>" (quoteKey): its texts differ by side.
export const RE_LABEL = /^re\/([0-9a-f]{16})\/([sr])$/;
export const quoteHash = (text) => hex(sha256(utf8ToBytes(String(text)))).slice(0, 16);
// The quote key, defined here once (page.mjs, storage.mjs and the agent's host use it). A message is { kind, sha256, text }:
// kind photo, voice or file with its sha256 → "<its label> <sha256>"; anything else → its text. A photo and a voice message
// go as a transfer too (a file of the same sha256), so one side may hold as a file what the other holds as a photo (a host
// gets a photo's preview and then its file): a quote is matched on the sha256 whatever the label (quoteHashes). The key
// sent keeps the label, which every earlier client matches.
export const QUOTE_LABELS = Object.freeze({ photo: PHOTO_LABEL, voice: VOICE_LABEL, file: FILE_LABEL });
const mediaSha = (q) => (q && Object.hasOwn(QUOTE_LABELS, q.kind) && typeof q.sha256 === 'string' && q.sha256 !== '' ? q.sha256 : null);
/** The text whose hash a reply to message q carries (reLabel(quoteKey(q), own)). */
export const quoteKey = (q) => { const s = mediaSha(q); return s !== null ? `${QUOTE_LABELS[q.kind]} ${s}` : String(q?.text ?? ''); };
/** The hashes a reply may name message q by: a photo, a voice message or a file by its sha256 under any of the three labels. */
export const quoteHashes = (q) => { const s = mediaSha(q); return s !== null ? Object.values(QUOTE_LABELS).map((l) => quoteHash(`${l} ${s}`)) : [quoteHash(String(q?.text ?? ''))]; };
/** The label of a reply to `text`, own: the sender's own message, else the recipient's. */
export const reLabel = (text, own) => `re/${quoteHash(text)}/${own ? 's' : 'r'}`;
/** A received message's label read as a reply: { sha, by: "them" (its sender quoted its own) | "me" }, or null. */
export const reOf = (label) => { const m = RE_LABEL.exec(typeof label === 'string' ? label : ''); return m ? { sha: m[1], by: m[2] === 's' ? 'them' : 'me' } : null; };
// Forwards: a message passed on from another chat carries the label FWD_LABEL and nothing else of where it came from (no
// sender, no chat: the body is exact, as above). An older client shows the label as a tag, the word itself; a forward is
// never a reply (one label a message).
export const FWD_LABEL = 'forwarded';
const NAME_BAD = /[\u0000-\u001f\u007f-\u009f\u061c\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069]/g;
/** A name as a peer sent it, for display: trimmed, control, bidi and invisible characters (store.mjs INVISIBLE: zero-width
 *  ones, joiners, the soft hyphen) dropped, at most THEIR_NAME_MAX; else null. */
export function theirName(v) {
  if (typeof v !== 'string') return null;
  const t = [...v.replace(NAME_BAD, '').replace(INVISIBLE, '').trim()].slice(0, THEIR_NAME_MAX).join('').trim();
  return t === '' ? null : t;
}
// Received files of one name and hash prefix kept side by side, at most (#onFile).
const FILE_COPIES = 64;
// A contact's folder of received files: its name as safeName keeps it, and 16 hex digits of the
// SHA-256 of its original DID, so two contacts whose names reduce alike never share one, and a
// rename keeps the DID part.
export const contactDir = (c) => `${safeName(c.name || 'contact')}-${hex(sha256(utf8ToBytes(c.did))).slice(0, 16)}`;
// Files arriving at once from one contact (#onFile): each holds up to 8 MiB of parts here.
const FILES_OPEN = 8;
// The relay lane's accept rule (#onFile; the direct lane's: transfer.mjs acceptRule): an own contact's files, or a friend's whose
// four words were compared (carrier.compared), land unasked; a friend's other files up to FILE_DAY_BYTES a UTC day; a quiet
// contact's, or one met by a public code whose words nobody checked, none. Past that the file is not kept: the receiver is
// told (dropped, file_ask: who, what, and how to let it in) and asks for it again. FILE_ASKED_MAX such manifests remembered (a day)
// so their chunks are dropped quietly.
export const FILE_DAY_BYTES = 25 * 1000 * 1000;
const FILE_ASKED_MAX = 64;
// Half the relay's publish brake (20 a second, 200 at once): past it the relay refuses publishes
// ("rate"), and closes the connection after 500 refusals in a minute (every refused publish
// counts, a no_reader too).
const RATE = { perSecond: 10, burst: 100 };
// Milliseconds. QUIET: no delivery for this long after connecting = the relay's queue is drained.
const QUIET = 400, DRAIN = 4000, ACK_MS = 15000, CONNECT_MS = 15000, HTTP_MS = 15000, HTTP_MAX = 65536;
// transport "auto": MQTT over TLS gets this long to answer the CONNECT before the dial goes to MQTT
// over WebSocket on 443. A network that lets only HTTPS out drops 8883 rather than refusing it.
export const PROBE_MS = 5000;
/** wake({ probe }): a session believed up answers its SUBACK within this long, else it is cut and dialled again. */
export const WAKE_PROBE_MS = 5000;
// resume() (the app back in front, a page thawed, a push wake): a session believed up is pinged (PINGREQ) and must hear a
// byte within RESUME_PROBE_MS, else it is cut and dialled at once, the backoff reset. A PUBLISH, SUBSCRIBE or UNSUBSCRIBE
// sent within RESUME_WINDOW_MS of a resume with no acknowledgement in RESUME_ACK_MS is a dead socket alike (cut, dialled at
// once), not a wait of ACK_MS then the backoff: a page frozen in the background came back to a socket the relay or the
// network had dropped without a word, the first read receipt waited 15 s for its PUBACK, then the dial (0.1.26).
// A relay down is dialled at once and its backoff reset by a resume at most once per RESUME_RESET_MS; a resume within it
// keeps the backoff's wait (a looped network signal never logs in at each call).
export const RESUME_PROBE_MS = 3000, RESUME_ACK_MS = 5000, RESUME_WINDOW_MS = 10000, RESUME_RESET_MS = 60000;
// While visible (the constructor's visible()): a session that heard nothing for LIVENESS[0] ms is pinged, looked at every
// LIVENESS[1] ms, and cut (dialled at once) when nothing comes back within LIVENESS[2] ms: a dead socket is found within
// their sum (70 s), not at MQTT.js's 1.5 × keepalive (6 min at the Android page's 240 s), and a slow one is left be.
export const LIVENESS = Object.freeze([50000, 10000, 10000]);
// Visible: a page's document not hidden; no document (Node): always.
const VISIBLE = () => globalThis.document?.visibilityState !== 'hidden';
export const TRANSPORTS = ['mqtts', 'wss', 'auto'];
// The WebSocket endpoint, as relay.json names it (relay/server.mjs WS_PATH) and as a relay with
// none is reached: on its HTTPS host.
export const WS_PATH = '/mqtt';
// MQTT.js buffers a packet whole before handing it over, up to MQTT's 256 MB (its own size check
// applies only to protocol version 5), and a code can name any host: a packet longer than the
// largest a relay forwards (relay/server.mjs MAX_FRAME: a 1 MB message and its header) cuts the
// connection (limitPackets).
export const MAX_PACKET = 1024 * 1024 + 1024;
const TICK = 3600 * 1000, BACKOFF = [1000, 60000];
// The MQTT keepalive, seconds: 60, unless the platform's env asks another (10 … the relay's 600). The Android page asks
// 240 (platform-android.mjs): hidden five minutes, a WebView runs its timers once a minute (Chromium's intensive
// throttling), so a 60 s ping came up to a minute late, the relay (1.5 × keepalive) dropped the session every few
// minutes, and each message in a gap waited for a push wake. At 240 the slack (120 s) covers that minute both ways.
export const KEEPALIVE_S = 60, KEEPALIVE_MIN_S = 10, KEEPALIVE_MAX_S = 600;
export const keepaliveOf = (platform) => { const k = platform?.env?.keepalive; return Number.isInteger(k) && k >= KEEPALIVE_MIN_S && k <= KEEPALIVE_MAX_S ? k : KEEPALIVE_S; };
// A connection that held this long resets the backoff when it closes; a shorter one does not, so a
// relay that accepts and closes at once is dialled ever more slowly, as one that refuses is.
const STABLE_MS = 60000;
// A session the relay ended itself (its notice session_*: relay/auth.mjs endWith), or a login it
// turned away (rate, relay_full): the next session waits backoff[0], 2 × that, … up to backoff[1] ms
// after it (BACKOFF by default: 1 s … 60 s), kept in the state (st.relays[relay].ended) so a new process waits too (0.1.17: a
// temporary identity cut by the relay logged in again at once, 30 times a minute, until the rate
// refused it). Reset by a session this client ends itself, or one the relay held ENDED_LASTS ms.
const ENDED_LASTS = 300000;
const ENDED_RETRY = new Set(['rate', 'relay_full', 'connect', 'timeout']);
// Login refusals no retry can fix.
const PERMANENT = new Set(['password', 'bundle', 'sig', 'retired_recovery', 'client_id', 'closed', 'challenge', 'relay', 'identity', 'client_old', 'handed_over']);
// A refusal by one of these is this process failing, not a message: the delivery is not acknowledged.
const INTERNAL = new Set(['lock', 'state', 'store', 'identity', 'time', 'handed_over']);
// The login checks relay/auth.mjs names on POST /check. Any other word from the relay is `connect`:
// a check name decides what this client does next, so a relay cannot pick one.
// client_old: a client of the dropped SHA-256 proof of work (relay/pow.mjs CLIENT_OLD); this one never is.
const LOGIN_CHECKS = new Set(['rate', 'password', 'challenge_unknown', 'challenge_expired', 'bundle', 'sig', 'retired_recovery', 'client_id', 'closed', 'pow', 'relay_full', 'client_old']);
// Refusals of an invite reply that a later round may get past: the reply stays queued.
const REPLY_RETRY = new Set(['rate', 'relay_full', 'quota_messages']);
// $sigelo/notice codes that refuse the publish, or the SUBSCRIBE, in flight (relay/README.md).
const PUBLISH_CODES = new Set(['push', 'too_large', 'quota_storage', 'quota_messages', 'rate', 'relay_full', 'pow', 'no_reader', 'presence_taken', 'presence_will', 'presence_full', 'public_cap', 'public_paused', 'public_revoked', 'public_once', 'code_expired']);
// A contact's envelope this agent cannot open for want of its epoch asks the writer for a new epoch
// by a fresh prekey bundle (RESYNC_CHECKS), at most once in this many seconds per contact after
// the last such bundle: the check comes before any decryption, so a relay can make one up. A
// failure inside that time is owed a bundle (resync_due), sent at the first round once the time
// has passed: dropped instead, every later envelope of a broken epoch was acknowledged and lost
// until one failed after the hour. Measured from the last bundle of any kind (pairing, top-up, an
// answer to `want`), a failure soon after pairing waited an hour for a bundle that cannot have been
// its answer. That bundle replaces every one-time key: its epoch's key may have been retired
// unopened, and a bundle listing none of the keys the writer holds ends its epoch (envelope.mjs
// acceptPrekeys). An envelope that begins an epoch here settles what is owed. A contact's request
// for a bundle (want) is held to the same pace, measured from the last bundle of any kind (a bundle
// sent within it crossed the request). So is a rotation notice sent again (the header's "contact
// notice").
const RESYNC = 3600;
// epoch_unknown: no envelope that carried the epoch's encapsulation came, and the writer has
// stopped carrying it, having read a reply of ours (envelope.mjs "Epoch recovery").
// prekey_reused, prekey_unknown: the epoch begins on a one-time key this agent has spent or no
// longer holds, as when the writer took a first envelope the relay stored for refused (a lost
// PUBACK, then a retransmit refused) and put its key back (envelope.mjs restartEpoch). Each of
// the writer's envelopes fails alike until its epoch ends: before, only by chance, up to 7 days
// later, when this agent's bundle fell due.
const RESYNC_CHECKS = new Set(['epoch_unknown', 'prekey_reused', 'prekey_unknown']);
// Seconds after which a topic the relay refused on a connection is asked again (the brake refilled,
// a claim expired, the disk freed): under the hourly round, so each round asks what the one before
// was refused. Refused once, it was never asked again while the connection lasted. Not at every
// round either: sync() may run often, and each topic the brake refuses again is a strike there.
const ASK_AGAIN = 3000;
// The market's lane (relay/listings.mjs): its topics and the refusals its notices name.
export const LANE_TOPIC = /^k\/[0-9a-f]{32}$/;
const LANE_CODES = new Set(['ask_taken', 'too_large', 'pow', 'ask_rate', 'no_reader', 'ask_full', 'ask_unasked', 'ask_budget', 'rate', 'relay_full']);
const SUBSCRIBE_CODES = new Set(['mailbox_taken', 'quota_mailboxes', 'pow', 'relay_full', 'rate']);
const LOOPBACK = new Set(['127.0.0.1', 'localhost', '[::1]']);
// Special-use and local names (RFC 6761, 6762, 7686, 8375), the top-level names ICANN will never
// delegate for their collisions with private networks (.corp, .home, .mail), and the habitual
// .internal, .intranet, .private, .lan and .localdomain.
const LOCAL_NAME = /(^|\.)(localhost|local|localdomain|test|example|invalid|onion|internal|intranet|private|corp|home|mail|lan|home\.arpa)$/;
// A host the dialer reads as an IPv4 address: its last label is a number, decimal or 0x and hex
// (the WHATWG URL parser's "ends in a number", which fetch uses; inet_aton reads the same). So
// 127.0.0.0x1 is 127.0.0.1. Codes spell hosts in lowercase (invite.mjs), so 0X never comes.
const IPV4_LIKE = /\.(?:[0-9]+|0x[0-9a-f]*)$/;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// Base64 over btoa and atob, which every runtime has (Buffer is Node's).
const b64 = (b) => {
  const u = b instanceof Uint8Array ? b : Uint8Array.from(b);
  let s = '';
  for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode.apply(null, u.subarray(i, i + 0x8000));
  return btoa(s);
};
const unb64 = (s) => { const t = atob(s), u = new Uint8Array(t.length); for (let i = 0; i < t.length; i++) u[i] = t.charCodeAt(i); return u; };
const sameBytes = (a, b) => { if (a.length !== b.length) return false; for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false; return true; };
// UTF-8 as readFileSync(…, 'utf8') reads it: a byte order mark is kept (JSON.parse refuses it, as before).
const utf8 = new TextDecoder('utf-8', { ignoreBOM: true });
const textOf = (bytes) => utf8.decode(bytes);
const randomId = () => hex(randomBytes(8));

// The message id (the agent task loop: a hook's SIGELO_MSG_ID, `reply --to`, MCP sigelo_reply): the
// same for one message wherever and however often it is read. A message: hex of the first 16 bytes of
// SHA-256 of the lines "sigelo-msg-id/0", the sender's original DID, the epoch id (hex) and the
// message number, both from the envelope's header (envelope.mjs "Layout"), which no two envelopes of
// one sender share. A file: of "sigelo-msg-id/0 file", the sender, the file's id (file.mjs). An item
// kept by an earlier version has none: then of "sigelo-msg-id/0 item" and the canonical JSON of what
// it holds {from, iat, received, label, content, path}, which do not change while it waits. Nothing
// of it goes on the wire.
export const MSG_ID = /^[0-9a-f]{32}$/;
// What a message item (not a file's: its last envelope alone proves nothing, and holds its bytes) carries for a re-verification away from this carrier (WATCH.md
// "Re-verifying a spooled message"): signed = { body, sig, epoch, n, key }, the body exactly as
// opened (sigelo-msg/0: v, typ, from, to, pair, epoch, n, iat, label, content), its detached sig,
// the header's epoch (hex) and number, and the key it verified under: the sender's current key as
// this store holds it (the genesis key of body.from in the sender's bundle, SPEC §9). verified: true
// says only what open() checked before the item existed (envelope.mjs check): sig under that key,
// from = the contact's current DID, to = ours, pair = this pairing, epoch and n = the header's.
// Anyone holding it can show the sender signed it (it is not deniable): forwarded, it is proof.
const signedOf = (r, c) => ({ signed: { body: r.body, sig: r.sig, epoch: r.epoch, n: r.n, key: c.current_key }, verified: true });
// At rest (the state's inbox, the log) a message's signed body leaves out its content, the item's own:
// the caps (INBOX_MAX, LOG_BYTES) hold as many messages as before. whole() puts it back as it goes out.
const atRest = (m) => { const b = m?.signed?.body; if (b === null || typeof b !== 'object' || !('content' in b)) return m; const { content: _c, ...body } = b; return { ...m, signed: { ...m.signed, body } }; };
const whole = (m) => { const b = m?.signed?.body; if (b === null || typeof b !== 'object' || 'content' in b || !('content' in m)) return m; return { ...m, signed: { ...m.signed, body: { ...b, content: m.content } } }; };
const idOf = (...parts) => hex(sha256(utf8ToBytes(parts.join('\n'))).subarray(0, 16));
export function messageId(m) {
  if (typeof m?.id === 'string' && MSG_ID.test(m.id)) return m.id;
  const held = { from: m?.from ?? null, iat: m?.iat ?? null, received: m?.received ?? null, label: m?.label ?? null, content: m?.content ?? null, path: m?.path ?? null };
  let text;
  try { text = canonicalize(held); } catch { text = JSON.stringify(held); }
  return idOf('sigelo-msg-id/0 item', text);
}
// What a reply needs of a message received (reply, replyStatus): its sender and when, and the last
// reply's ids and state, in the state file, RECEIVED_DAYS at most and the newest RECEIVED_MAX.
export const RECEIVED_DAYS = 30, RECEIVED_MAX = 2048;
function received(st, id, from, now) {
  const r = (st.received ??= {});
  r[id] ??= { from, ts: now };
  for (const [k, v] of Object.entries(r)) if (!(v.ts > now - RECEIVED_DAYS * DAY)) delete r[k];
  const keys = Object.keys(r);
  if (keys.length > RECEIVED_MAX) for (const k of keys.sort((a, b) => r[a].ts - r[b].ts).slice(0, keys.length - RECEIVED_MAX)) delete r[k];
  return r[id];
}
// What send_status needs of a message sent (sendStatus): its contact, its parts' ids and those not yet acknowledged
// by the relay (wait), queued / sent / refused and when, in the state file, SENT_DAYS at most and the newest SENT_MAX.
export const SENT_DAYS = 7, SENT_MAX = 1024;
function sentRecord(st, id, rec, now) {
  const r = (st.sent ??= {});
  r[id] = rec;
  for (const [k, v] of Object.entries(r)) if (!(v.queued > now - SENT_DAYS * DAY)) delete r[k];
  const keys = Object.keys(r);
  if (keys.length > SENT_MAX) for (const k of keys.sort((a, b) => r[a].queued - r[b].queued).slice(0, keys.length - SENT_MAX)) delete r[k];
}
const isoOf = (t) => new Date(t * 1000).toISOString().replace('.000', '');
const clientIdOf = (original) => 's' + hex(sha256(utf8ToBytes(original))).slice(0, 24);
// Operators as hinted and proved: each with its attestation's expiry, so a renewal goes again.
const opKey = (mine, ops) => [...ops].sort().map((d) => `${d} ${mine.exp.get(d)}`).join();
// Whether a session as the state holds it (dumpSession) has a prekey bundle of contact c's that an
// epoch can begin on (envelope.mjs prekeysMissing): of this pairing, signed as c's current DID, unexpired.
const theirPrekeys = (c, d, pair, now) => {
  const p = d?.pair === pair ? d.out.prekeys : null;
  return Boolean(p) && p.did === c.current_did && now < p.exp;
};
// The four words of a pairing (short.mjs), from its pairing key as the store holds it (hex), or null.
const wordsOf = (pairKey) => (typeof pairKey === 'string' ? fingerprint(pairId(hexToBytes(pairKey))) : null);
// The refusals of POST /park this client names (relay/park.mjs, and the login's: auth.mjs).
const PARK_CHECKS = new Set(['park', 'park_taken', 'park_full', 'pow', 'public_pro', 'public_full', 'public_topic', ...LOGIN_CHECKS]);
// An accept's reply topic and key: a public code's are the joiner's own (public.mjs joinerKeys), else the code's.
const replyOf = (id, p) => (p.public ? joinerKeys(hexToBytes(p.secret), id) : inviteKeys(hexToBytes(p.secret)));
// An accept's answer topic: a public code's mailbox, else the code's invite topic.
const answerTopicOf = (p) => (p.public ? publicKeys(hexToBytes(p.secret)).answer_topic : inviteKeys(hexToBytes(p.secret)).answer_topic);
// A public code's state as contacts() and the page show it (requests without the answers they hold).
const publicView = (nonce, p, now) => ({ id: nonce, name: p.name, short: p.short, words: p.words, link: p.short ? publicLink(p.short, p.words) : null, exp: p.exp, relay: p.relay,
  cap: p.cap, open: p.open, paused: p.paused, today: p.day === Math.floor(now / DAY) ? p.n : 0, chats: p.chats,
  requests: Object.values(p.requests).map(({ id, did, current_did, words, received, exp }) => ({ id, did, current_did, words, received, exp })) });
// The refusals of POST /gift this client names (relay/gifts.mjs, allowance.mjs, operator.mjs, and the login's).
const GIFT_CHECKS = new Set(['gift', 'gift_member', 'gift_term', 'pow', ...LOGIN_CHECKS]);

// ---------------------------------------------------------------- configuration

/** The contact store, this carrier's state, the files received and the inbox log, beside the identity file: x.json → x.contacts.json, x.carrier.json, x.files/, x.inbox.log. */
export function pathsFor(identityFile) {
  const base = identityFile.replace(/\.json$/, '');
  return { store: `${base}.contacts.json`, state: `${base}.carrier.json`, files: `${base}.files`, log: `${base}.inbox.log` };
}

/**
 * Where relay "host[:port]" is reached: MQTT over TLS on port (8883), HTTPS on 443, MQTT over
 * WebSocket at wss://host/mqtt. endpoints: { [relay]: { mqtt, http, ws? } } overrides, e.g. a relay
 * on loopback: mqtt may be mqtts:// or wss://, ws wss:// (by default the http origin at /mqtt);
 * plain mqtt://, ws:// and http:// only to a loopback address, so nothing leaves the machine in clear.
 */
export function endpointOf(relay, endpoints = {}) {
  const o = endpoints && Object.hasOwn(endpoints, relay) ? endpoints[relay] : null;
  if (!o) {
    const [host, port] = relay.split(':');
    return { mqtt: `mqtts://${host}:${port ?? MQTT_PORT}`, http: `https://${host}`, ws: `wss://${host}${WS_PATH}` };
  }
  const check = (k, ok) => {
    let u;
    try { u = new URL(o[k]); } catch { fail('relay', `${relay}: endpoints.${k} is not a URL`); }
    const [secure, plain] = ok.find(([sec, pl]) => u.protocol === sec || u.protocol === pl) ?? ok[0];
    if (u.protocol !== secure && !(u.protocol === plain && LOOPBACK.has(u.hostname))) fail('relay', `${relay}: endpoints.${k} must be ${ok.map(([x]) => `${x}//`).join(' or ')} (${ok.map(([, x]) => `${x}//`).join(' or ')} only to a loopback address)`);
  };
  check('mqtt', [['mqtts:', 'mqtt:'], ['wss:', 'ws:']]);
  check('http', [['https:', 'http:']]);
  const http = o.http.replace(/\/+$/, '');
  if (o.ws !== undefined) check('ws', [['wss:', 'ws:']]);
  return { mqtt: o.mqtt, http, ws: o.ws ?? http.replace(/^http/, 'ws') + WS_PATH };
}

/**
 * Whether relay "host[:port]" is a public DNS name. Accepting a code dials its relay (HTTPS, then
 * MQTT over TLS) with this agent's DID, and anyone can make a code: a stranger's must not point
 * the agent at its own network. Not public: an IP address in any spelling the dialer reads as one
 * (IPV4_LIKE; codes hold no IPv6 literal), a single label, a special-use or local name. The check
 * reads the name only, and the address is not checked at connect time: a name whose DNS answers
 * an inside address passes, as does one the resolver completes with a search domain inside
 * (kubernetes.default under ndots:5). Such a host gets GET /challenge with this agent's DID and an
 * MQTT dial, over TLS; nothing it answers reaches the code's author.
 */
export function publicRelay(relay) {
  const host = relay.split(':')[0];
  return host.includes('.') && !IPV4_LIKE.test(host) && !LOCAL_NAME.test(host);
}

const retentionOk = (n) => Number.isSafeInteger(n) && n >= 1 && n <= RETENTION_MAX_DAYS;
// A relay named by the operator (invite, unpark, accept --relay): a host[:port] as a code names it.
const relayArg = (relay) => { try { checkRelay(relay); } catch { fail('relay', `--relay ${JSON.stringify(relay)}: want a lowercase host[:port], as relay.example.org`); } return relay; };

/** The free tier's retention in days that a relay's relay.json states (limits.free.retention_days), or null. */
export function retentionOf(info) {
  const n = info?.limits?.free?.retention_days;
  return retentionOk(n) ? n : null;
}

/** SIGELO_RELAY (the relay new invites name), SIGELO_RELAY_ENDPOINTS (JSON, as endpointOf), SIGELO_RELAY_RETENTION_DAYS, SIGELO_RELAY_TRANSPORT,
 *  SIGELO_SHORT_RELAY (the relay of an eight-character code: relay.sigelo.ai; a network of one's own, or a test, names its own),
 *  SIGELO_RELAY_REGISTRY (the registry's URL, default https://sigelo.ai/relays.json; "off": the cache only). */
export function optionsFromEnv(env = process.env) {
  const o = {};
  if (env.SIGELO_RELAY) o.relay = env.SIGELO_RELAY;
  if (env.SIGELO_SHORT_RELAY) { try { checkRelay(env.SIGELO_SHORT_RELAY); } catch { fail('relay', 'SIGELO_SHORT_RELAY: want a lowercase host[:port]'); } o.shortRelay = env.SIGELO_SHORT_RELAY; }
  if (env.SIGELO_RELAY_REGISTRY) o.registry = env.SIGELO_RELAY_REGISTRY === 'off' ? false : env.SIGELO_RELAY_REGISTRY;
  if (env.SIGELO_RELAY_ENDPOINTS) {
    try { o.endpoints = JSON.parse(env.SIGELO_RELAY_ENDPOINTS); } catch { fail('relay', 'SIGELO_RELAY_ENDPOINTS is not JSON: want {"<relay>": {"mqtt": "mqtts://…", "http": "https://…"}}'); }
  }
  if (env.SIGELO_RELAY_RETENTION_DAYS) {
    const n = Number(env.SIGELO_RELAY_RETENTION_DAYS);
    if (!retentionOk(n)) fail('relay', `SIGELO_RELAY_RETENTION_DAYS: whole days, 1 to ${RETENTION_MAX_DAYS} (the reader's tier)`);
    o.retentionDays = n;
  }
  if (env.SIGELO_RELAY_TRANSPORT) {
    if (!TRANSPORTS.includes(env.SIGELO_RELAY_TRANSPORT)) fail('relay', `SIGELO_RELAY_TRANSPORT: ${TRANSPORTS.join(', ')} (MQTT over TLS on 8883, over WebSocket on 443, or the first then the second)`);
    o.transport = env.SIGELO_RELAY_TRANSPORT;
  }
  return o;
}

// ---------------------------------------------------------------- files

// One lock for the store and the state (platform.transact: Node's is the lock file `<state>.lock`):
// every change is load, change, save inside it, so a CLI verb and a long-running carrier on the same
// identity cannot undo each other.
// Why every operation of a handed-over identity refuses (handOver), in one line.
const handedOverWhy = (h) => `this identity was handed over to its operator${Number.isSafeInteger(h?.at) ? ` on ${new Date(h.at * 1000).toISOString().slice(0, 10)}` : ''}: another copy runs it now, and this one no longer sends, reads or logs in (ENROL.md "Retire, reuse")`;
// The text each loaded state was read as, or last written as: saveState writes only a state that changed. Every write
// is synced to the disk (platform-node.mjs replaceSynced), milliseconds each on flash storage, and most locks change
// nothing: rewriting it at each of them slowed every request (a remote control's burst outran its rate cap).
const onDisk = new WeakMap();
function loadState(files, path, self) {
  const raw = files.read(path), text = raw !== null ? textOf(raw) : null;
  const s = text !== null ? JSON.parse(text) : { v: V, self, relays: {}, peers: {}, pending: [], inbox: [], events: [], dropped: {}, failing: {}, answered: {} };
  if (text !== null) onDisk.set(s, text);
  if (s.v !== V || s.self !== self) fail('state', `${path} is not the ${V} state of ${self}`);
  // Written by an earlier version of this file, which kept neither.
  s.events ??= []; s.failing ??= {}; s.answered ??= {};
  // Call signalling an earlier version kept here (with its SDP): gone at the next save.
  delete s.calls;
  return s;
}

// The state holds chain keys and prekey secrets: 0600, a fresh temporary name created exclusively,
// then renamed (store.mjs save(); platform files.write).
function saveState(files, path, s) {
  const text = JSON.stringify(s);
  if (onDisk.get(s) === text) return;
  files.write(path, utf8ToBytes(text));
  onDisk.set(s, text);
}

// A session (envelope.mjs) as JSON: every key and counter, bytes as base64. Restored from the
// state at every operation and saved only when the operation succeeded, so a failed one leaves
// nothing half-done.
function dumpSession(s) {
  const p = s.out.prekeys, e = s.out.epoch, h = s.in.prekeys;
  return {
    pair: s.pair,
    out: {
      prekeys: p && { did: p.did, iat: p.iat, exp: p.exp, keys: p.keys.map((k) => [k.id, b64(k.pk)]), last_resort: [p.last_resort.id, b64(p.last_resort.pk)] },
      used: [...s.out.used], returned: [...s.out.returned],
      epoch: e && { id: b64(e.id), ck: b64(e.ck), n: e.n, started: e.started, kem: b64(e.kem), lastResort: e.lastResort, oneTime: e.oneTime, again: e.again, self: e.self, peer: e.peer, carry: e.carry },
    },
    in: {
      prekeys: {
        did: h.did, used: [...h.used], replaced: h.replaced, issued: h.issued, acked: h.acked,
        oneTime: [...h.oneTime].map(([id, k]) => [id, b64(k.publicKey), b64(k.secretKey), k.iat]),
        lastResort: h.lastResort.map((k) => [k.id, k.iat, b64(k.publicKey), b64(k.secretKey)]),
        retired: [...h.retired].map(([id, k]) => [id, b64(k.secretKey), k.lastResort, k.until, k.iat]),
      },
      epochs: [...s.in.epochs].map(([id, x]) => [id, x.ck && b64(x.ck), x.high, [...x.skipped].map(([i, k]) => [i, b64(k.mk), k.until]), [...x.seen], x.lastResort, x.prekey, x.until]),
      ended: [...s.in.ended],
    },
  };
}

function loadSession(s, d) {
  const p = d.out.prekeys, e = d.out.epoch, h = d.in.prekeys;
  s.out.prekeys = p && { did: p.did, iat: p.iat, exp: p.exp, keys: p.keys.map(([id, pk]) => ({ id, pk: unb64(pk) })), last_resort: { id: p.last_resort[0], pk: unb64(p.last_resort[1]) } };
  s.out.used = new Set(d.out.used);
  s.out.returned = new Set(d.out.returned ?? []);   // written before keys were put back: none
  // An epoch written before envelopes repeated the encapsulation: it repeats it from now on until
  // a reply (envelope.mjs, "Epoch recovery"), which costs bytes only.
  s.out.epoch = e && { ...e, id: unb64(e.id), ck: unb64(e.ck), kem: unb64(e.kem), carry: e.carry ?? true };
  const k = new Prekeys();
  k.did = h.did;
  // Written before used ids had a time (an array of ids), and before keys had their issue time and
  // replaced, issued and acked: Prekeys expire gives each id one, a reissue is due at once, and a
  // key of no known time counts as listed in every bundle (consume).
  k.used = new Map(h.used.map((x) => (typeof x === 'string' ? [x, undefined] : [x[0], x[1] ?? undefined])));
  k.replaced = h.replaced ?? 0; k.issued = h.issued ?? 0; k.acked = h.acked ?? 0;
  for (const [id, pk, sk, iat] of h.oneTime) k.oneTime.set(id, { publicKey: unb64(pk), secretKey: unb64(sk), iat: iat ?? 0 });
  k.lastResort = h.lastResort.map(([id, iat, pk, sk]) => ({ id, iat, publicKey: unb64(pk), secretKey: unb64(sk) }));
  for (const [id, sk, lastResort, until, iat] of h.retired) k.retired.set(id, { secretKey: unb64(sk), lastResort, until, iat: iat ?? 0 });
  s.in.prekeys = k;
  // Entries written before receiving keys had a time carry none: envelope.mjs expire gives them one.
  s.in.epochs = new Map(d.in.epochs.map(([id, ck, high, skipped, seen, lastResort, prekey, until]) =>
    [id, { ck: ck === null ? null : unb64(ck), high, skipped: new Map(skipped.map(([i, mk, at]) => [i, { mk: unb64(mk), until: at ?? undefined }])), seen: new Set(seen), lastResort, prekey, until: until ?? undefined }]));
  s.in.ended = new Map(d.in.ended ?? []);
  return s;
}

// ---------------------------------------------------------------- frames

const ZERO_EPOCH = new Uint8Array(16), FRAME_HEAD = 22, NONCE = 24;
/** The contact notice's key: HKDF-SHA256(K, salt "sigelo-notice/0", info = from ‖ "\n" ‖ to), original DIDs. */
// The header's "Operator hints": what `from` (an original DID) shows of operator `op`, as hex.
export const operatorHint = (K, kind, from, op) => hex(hmac(sha256, K, utf8ToBytes(`${OPERATOR_LABEL} ${kind}\n${from}\n${op}`)));
export const noticeKey = (K, from, to) => hkdf(sha256, K, utf8ToBytes('sigelo-notice/0'), utf8ToBytes(`${from}\n${to}`), 32);
/** The prekeys frame's key: HKDF-SHA256(K, salt "sigelo-prekeys/0", info = from ‖ "\n" ‖ to), original DIDs. */
export const prekeysKey = (K, from, to) => hkdf(sha256, K, utf8ToBytes('sigelo-prekeys/0'), utf8ToBytes(`${from}\n${to}`), 32);
/** Presence (the header's "Presence"): the topic from → to, and its marker's key; original DIDs. */
export const KIND_PRESENCE = 6, PRESENCE_V = 'sigelo-presence/0', PRESENCE_WILL = '$sigelo/presence';
export const presenceTopic = (K, from, to) => 'p/' + hex(hkdf(sha256, K, utf8ToBytes('sigelo-presence/0'), utf8ToBytes(`${from}\n${to}`), 16));
export const presenceKey = (K, from, to) => hkdf(sha256, K, utf8ToBytes('sigelo-presence-key/0'), utf8ToBytes(`${from}\n${to}`), 32);

/** A kind 1, 2, 4 or 5 frame (the header's "Frames"). rng(24) gives the nonce: a parameter so a test fixes every byte. */
export function seal(kind, key, t, value, rng = randomBytes) {
  const head = header(kind, ZERO_EPOCH, 1), nonce = rng(NONCE);
  return concatBytes(head, nonce, xchacha20poly1305(key, nonce, concatBytes(head, utf8ToBytes(t))).encrypt(pad(utf8ToBytes(canonicalize(value)))));
}

/** Checks, in order: frame (header), aead, padding, plaintext (strict JSON that is its own JCS). Throws MsgError only. */
export function unseal(kind, key, t, bytes) {
  const head = header(kind, ZERO_EPOCH, 1);
  if (bytes.length < FRAME_HEAD + NONCE + 256 + 16 || !sameBytes(bytes.subarray(0, FRAME_HEAD), head)) fail('frame', `not a kind ${kind} frame`);
  let pt;
  try { pt = xchacha20poly1305(key, bytes.subarray(FRAME_HEAD, FRAME_HEAD + NONCE), concatBytes(head, utf8ToBytes(t))).decrypt(bytes.subarray(FRAME_HEAD + NONCE)); } catch {
    fail('aead', 'does not decrypt: tampered, or not for this topic');
  }
  const text = unpad(pt);
  let v;
  try { v = parseBytes(text); } catch (e) { fail('plaintext', `not JSON: ${e.message}`); }
  // parseBytes reads what JCS cannot write (a float, a lone surrogate, an integer past 2^53), and
  // canonicalize throws on it. That is this frame's refusal: any other exception would read as
  // this process failing, and the relay would deliver the frame again at every connection.
  let jcs;
  try { jcs = canonicalize(v); } catch (e) { fail('plaintext', `no canonical form: ${e.message}`); }
  if (!sameBytes(utf8ToBytes(jcs), text)) fail('plaintext', 'not the JCS form of its value');
  return v;
}

// What a contact needs to follow a rotation, and to check a pairing: the chain. Attestations and
// bindings stay out (the store keeps neither).
const chainOf = (b) => ({ v: 'sigelo/0', typ: 'bundle', genesis: b.genesis, rotations: b.rotations, bindings: [], attestations: [], issuers: [] });
const BUNDLE_KEYS = ['v', 'typ', 'genesis', 'rotations', 'bindings', 'attestations', 'issuers'];
// What a relay reads: the chain, and operator attestations for this relay with their issuers (plan
// §3 "Operator attestation", at most 4). Never bindings: a Monero address is no relay's business.
function loginBundle(b, relay) {
  const ops = (b.attestations ?? []).filter((a) => a?.body?.ctx === 'sigelo-relay/operator' && a.body.claims?.relay === relay).slice(0, 4);
  const iss = new Set(ops.map((a) => a.body.iss));
  return { ...chainOf(b), attestations: ops, issuers: (b.issuers ?? []).filter((g) => iss.has(didOf(g))) };
}

// What the store keeps of a contact's chain after a notice: the rotation followed on each edge of
// `chain` (verify's result over `rotations`), as relay/auth.mjs chainRotations keeps a login's. It
// is bounded by the chain's length and holds every recovery the walk followed, so a recovery seen
// once still beats the thief; superseded forks and rotations no walk reaches are not kept. One
// rotation on an edge is the one followed. Two on one edge can only be a copy that differs (SPEC
// §7.3 passes over an invalid one): the first is kept, and the walk over the kept ones alone must
// give the same chain, or the notice is refused.
function followed(genesis, rotations, chain, now) {
  if (chain.length - 1 > MAX_ROTATIONS) fail('bundle', `the merged chain holds ${chain.length - 1} rotations, more than ${MAX_ROTATIONS}`);
  const edge = new Map(chain.slice(1).map((d, i) => [`${chain[i]} ${d}`, i]));
  const picked = [];
  let two = false;
  for (const x of rotations) {
    const i = edge.get(`${x.body.id} ${x.body.next}`);
    if (i === undefined) continue;
    if (picked[i]) two = true; else picked[i] = x;
  }
  // The walk followed a rotation on every edge, from these same rotations: a gap is a store file
  // that changed under the lock.
  for (let i = 0; i < chain.length - 1; i++) if (!picked[i]) fail('store', `no rotation from ${chain[i]} to ${chain[i + 1]} among those merged`);
  if (!two) return picked;
  let again;
  try { again = verify(chainOf({ genesis, rotations: picked }), now); } catch (e) { fail('bundle', `REJECT: ${e.message}`); }
  if (again.chain.join(' ') !== chain.join(' ')) fail('bundle', 'two rotations on one edge of the chain, the first not valid');
  return picked;
}

// Whether `fresh` (a notice's rotations the store does not hold) brings a recovery rotation signed
// by a recovery key contact c's chain commits to: the one its original genesis names (the notice's
// genesis, when its DID is c's original one) or one a held rotation's genesis names. Only the
// contact's owner holds that key, so such a notice is checked past NOTICE_CHECKS: a thief spending
// the count must not keep the owner's recovery out. It decides only whether the notice is checked
// now; verify() and store.admit decide the rest. Two at most are tried: an honest notice brings one.
function recovers(c, bundle, fresh) {
  const commits = new Set(c.rotations.map((x) => x.next_genesis.recovery));
  try { if (didOf(bundle.genesis) === c.did) commits.add(bundle.genesis.recovery); } catch {}
  return fresh.filter((x) => x?.body?.reason === 'recovery').slice(0, 2).some((x) => {
    try { return commits.has(commitmentOf(x.body.recovery_key)) && verifySig(x.body.recovery_key, x.body, x.sig); } catch { return false; }
  });
}

// ---------------------------------------------------------------- relay login

/**
 * GET /challenge's `pow` → its cost { m, t, p } when this client computes it: {v: 1, alg:
 * "argon2id", m, t, p} with these keys only, 1 lane, and m (KiB) and t within POW_COST; else null.
 */
export function powCost(fn) {
  if (!exact(fn, ['v', 'alg', 'm', 't', 'p']) || fn.v !== POW_V || fn.alg !== 'argon2id' || fn.p !== 1) return null;
  if (!Number.isInteger(fn.m) || fn.m < 8 || fn.m > POW_COST.m || !Number.isInteger(fn.t) || fn.t < 1 || fn.t > POW_COST.t) return null;
  return { m: fn.m, t: fn.t, p: 1 };
}

/**
 * The first c (0, 1, 2, …) with Argon2id(password = "sigelo-relay-pow/1\n" ‖ host ‖ original DID ‖
 * nonce ‖ c, salt = SHA-256(nonce) cut to 16 bytes; cost's m KiB, t passes, 1 lane; 32 bytes)
 * starting with `bits` zero bits (relay/pow.mjs), or null once
 * Date.now() passes `deadline`. 0 bits: "0", nothing evaluated. pow: the platform's search (Node's
 * yields to the event loop after each evaluation, ~0.5 s on a phone, so the process's connections,
 * keepalives and other identities carry on during a search of minutes); cost: powCost's.
 */
export function solvePow(host, original, nonce, bits, deadline = Infinity, pow = nodePlatform.pow, cost = POW_COST, onProgress = undefined) {
  if (bits === 0) return Promise.resolve('0');
  const salt = sha256(utf8ToBytes(nonce)).subarray(0, 16);
  return pow({ prefix: `sigelo-relay-pow/1\n${host}${original}${nonce}`, salt, ...cost }, bits, { deadline, ...(onProgress && { onProgress }) });
}

// The answer body is read as it arrives and cut off past HTTP_MAX, whatever Content-Length says:
// a chunked answer has none, and a code can name any host. A redirect is not followed: through
// one, a relay would send this GET, or POST /check and the login in it, to any host, port and path,
// past publicRelay's check on the code's host. A relay never needs one: `connect`.
async function http(platform, url, init = {}) {
  let res;
  const at = where(url), http = { url, method: init.method ?? 'GET' };
  const t0 = Date.now();
  try {
    res = await platform.fetch(url, { ...init, signal: AbortSignal.timeout(HTTP_MS) });
  } catch (e) {
    const why = e.name === 'TimeoutError' ? `no answer within ${HTTP_MS / 1000} s` : e.cause?.code ?? e.cause?.message ?? e.message;
    fail('connect', `cannot reach the relay at ${at} (${why}): check the network and SIGELO_RELAY / SIGELO_RELAY_ENDPOINTS, then try again`, { cause: e, http });
  }
  http.status = res.status;
  // The relay's clock (Date, whole seconds) and the round trip to it, for clockOffset.
  const rtt = Date.now() - t0, date = Date.parse(res.headers.get('date') ?? '');
  if ((res.status >= 300 && res.status < 400) || res.type === 'opaqueredirect') {
    try { await (res.body?.cancel?.() ?? res.body?.destroy?.()); } catch {}
    fail('connect', `${at}: answered ${res.status}, a redirect, which this client does not follow`, { http });
  }
  if (Number(res.headers.get('content-length') ?? 0) > HTTP_MAX) fail('connect', `${at}: answer over ${HTTP_MAX} bytes`, { http });
  const chunks = [];
  let n = 0;
  try {
    // Leaving the loop by a throw cancels the stream: nothing more is read.
    for await (const chunk of res.body ?? []) {
      n += chunk.length;
      if (n > HTTP_MAX) fail('connect', `${at}: answer over ${HTTP_MAX} bytes`, { http });
      chunks.push(chunk);
    }
  } catch (e) {
    if (e instanceof MsgError) throw e;
    fail('connect', `${at}: the answer broke off (${e.cause?.code ?? e.message}): try again`, { cause: e, http });
  }
  let body = null;
  const raw = concatBytes(...chunks);
  try { body = parseBytes(raw); } catch {}
  // Seconds the relay asks to wait (Retry-After), when it says.
  const after = Number(res.headers.get('retry-after'));
  // What a refusal carries for SIGELO_DEBUG: the status and the start of the body as received.
  http.body = new TextDecoder().decode(raw.subarray(0, 512));
  return { status: res.status, body, retryAfter: Number.isSafeInteger(after) && after > 0 ? after : null, http, date: Number.isNaN(date) ? null : date, rtt };
}

// A fetch that failed because the connection closed before any byte of the answer (http's 'connect' with the fetch's
// error as cause): no answer was read, so one more try on a fresh connection says what the relay says.
const CLOSED_EARLY = new Set(['UND_ERR_SOCKET', 'UND_ERR_CLOSED', 'ECONNRESET', 'EPIPE']);
function closedEarly(e) {
  if (!(e instanceof MsgError) || e.check !== 'connect' || e.http?.status !== undefined) return false;
  for (let c = e.cause, n = 0; c && n < 4; c = c.cause, n++) if (CLOSED_EARLY.has(c.code) || c.message === 'other side closed') return true;
  return false;
}

// A URL as a refusal shows it: no query (it carries the DID), no code hash.
function where(url) {
  try { const u = new URL(url); return u.origin + u.pathname.replace(/\/[0-9a-f]{64}$/, '/<code hash>'); } catch { return String(url); }
}
// A refusal of a relay's HTTP answer r, with the answer kept for SIGELO_DEBUG.
const refuse = (check, why, r) => fail(check, why, { http: r.http });
// When to try again after a 429: the relay's Retry-After, else the window its brake counts in.
const retryIn = (r, window) => (r.retryAfter ? `wait ${r.retryAfter} s` : `wait ${window}`);
// A status no answer about this agent: the relay is down, restarting, or behind a proxy that is.
// A time as a person reads it: "14:03 UTC", with the date when it is not today's (now's).
const clockText = (t, now) => {
  const d = new Date(t * 1000).toISOString(), day = d.slice(0, 10);
  return `${d.slice(11, 16)} UTC${day === new Date(now * 1000).toISOString().slice(0, 10) ? '' : ` on ${day}`}`;
};
const statusWhy = (r, what) => `the relay answered ${r.status} to ${what}${r.status >= 500 ? ': it is down or restarting; try again in a few minutes' : ': try again later; SIGELO_DEBUG=1 shows the answer'}`;
/** A long code (or one fetched by a short one: parked) read with parseInvite; a malformed one
 *  is refused saying how the input was read, so a mistyped short code never reads "does not
 *  start with sgl1". */
export function readCode(text, now, how = 'long') {
  try { return typeof text === 'string' && text.startsWith('sgl2') ? parsePublicCode(text, now) : parseInvite(text, now); } catch (e) {
    if (!(e instanceof MsgError) || !['code_checksum', 'code_length', 'code_version'].includes(e.check)) throw e;
    const as = how === 'parked' ? 'the long code the relay holds for this short code does not parse; ask the inviter for a new one'
      : `read as a long code (it starts sgl1, or has more than 12 characters; a short code has 8, like K7F3-Q9ZP, or 12): ${reason(e)}`;
    throw new MsgError(e.check, how === 'parked' ? `${as} (${reason(e)})` : as, { cause: e });
  }
}

// A short code is spent once fetched (unpark): a refusal after that would lose the long code it
// stood for, so the refusal carries it (.long, and in its words). Not when the answer it made
// still stands (queued, or held by the relay: .kept) nor when the code was answered already, nor when the long code
// would be refused the same way (a contact revoked here, four words that are not the inviter's), nor on a question.
export function keepLong(e, long) {
  if (e?.kept || e?.lapsed || ['mailbox_taken', 'revoked', 'words', 'words_check'].includes(e?.check)) return e;
  const k = new MsgError(e instanceof MsgError ? e.check : 'error', `${e instanceof Error ? reason(e) : String(e)}. The short code is used up; its long code: ${long} (keep this; accept it with the long code)`, { cause: e, http: e?.http });
  k.long = long;
  return k;
}

// Whose quota a quota_storage refusal is (relay/allowance.mjs `side`), in this client's words: a
// contact whose own queue is full, or whose operator's Pro lapsed, must not read as a broken relay.
const QUOTA_SIDES = new Set(['reader', 'sender', 'relay']);
// The relay's "tier" notice (relay/allowance.mjs): {tier: free | pro, groups: {max, members}}, whole
// numbers within what a roster can hold (group.mjs LIMITS.pro.members), else ignored. → {tier, groups} | null.
const GROUP_MEMBERS_MAX = 64, GROUPS_TOLD_MAX = 10000;
export function groupTierOf(n) {
  const g = n?.groups, whole = (x, lo, hi) => Number.isSafeInteger(x) && x >= lo && x <= hi;
  if ((n?.tier !== 'free' && n?.tier !== 'pro') || g === null || typeof g !== 'object' || !whole(g.max, 0, GROUPS_TOLD_MAX) || !whole(g.members, 2, GROUP_MEMBERS_MAX)) return null;
  return { tier: n.tier, groups: { max: g.max, members: g.members } };
}
// The relay's TURN credential ({code: "turn", turn}, relay/turn.mjs): {v, urls (1 to 4 turn: URIs), username, credential, exp},
// each checked, else ignored. → {urls, username, credential, exp} | null.
const TURN_URL = /^turns?:[A-Za-z0-9.-]{1,253}(:\d{1,5})?(\?transport=(udp|tcp))?$/;
export function turnOf(t) {
  if (t === null || typeof t !== 'object' || Array.isArray(t) || Object.keys(t).sort().join() !== 'credential,exp,urls,username,v' || t.v !== TURN_V) return null;
  if (!Array.isArray(t.urls) || t.urls.length < 1 || t.urls.length > 4 || !t.urls.every((u) => typeof u === 'string' && TURN_URL.test(u))) return null;
  if (typeof t.username !== 'string' || !/^[\x21-\x7e]{1,128}$/.test(t.username) || typeof t.credential !== 'string' || !/^[A-Za-z0-9+/=]{1,128}$/.test(t.credential)) return null;
  if (!Number.isSafeInteger(t.exp) || t.exp <= 0) return null;
  return { urls: [...t.urls], username: t.username, credential: t.credential, exp: t.exp };
}
const quotaWhy = (r, name) => (r.code !== 'quota_storage' ? null
  : r.side === 'reader' ? `${name}'s side is over its storage quota (its queue is full, or its operator's Pro lapsed): nothing is wrong with your relay or your allowance; send again once ${name}'s agent has collected its messages (${relaySays(r.detail)})`
    : r.side === 'sender' ? `your network has used its share of this relay's free storage: send again once messages are collected or expire (${relaySays(r.detail)})` : null);
// Text a relay writes reaches the operator, and perhaps a model, inside this client's messages:
// quoted and cut short, so it reads as data.
const relaySays = (s) => `the relay says ${JSON.stringify(String(s ?? '').slice(0, 200))}`;
// A refusal's words without its check: a verb that adds to them keeps one "check: " in front.
const reason = (e) => (e instanceof MsgError && e.message.startsWith(`${e.check}: `) ? e.message.slice(e.check.length + 2) : e.message);
// Why nothing goes to a contact marked re_pair (the header's "After a recovery").
const rePairWhy = (c) => (c.re_pair === 'contact_recovery'
  ? `${c.name} recovered its identity after a theft: the pairing key may be the thief's; pair again (invite, accept) before writing`
  : `this agent recovered its identity: the pairing key with ${c.name} may be the thief's; pair again (invite, and ${c.name}'s operator accepts the code) before writing`);

// A re-pair keeps a known contact's name (store.admit), unless the owner named the answer
// (`accept --name`): then that name. The inviter's `invite --name` names a new contact only: the
// code may be answered by anyone, and a re-key code's name is the contact's own. → the contact.
// The owner's name wins over one a contact told or was given here (store.mjs claimName): that holder is renamed.
function renamed(store, c, entry, events = null) {
  if (entry.named === true && c.name !== entry.name) {
    const moved = store.claimName(c.did, entry.name);
    if (moved) events?.push({ type: 'named', did: moved.did, name: moved.name });
    else { c.name = store.freeName(entry.name, c.did); store.save(); }
  }
  return c;
}

// Why messages to a contact wait after a no_reader (the header's "Mailboxes"): its agent has not
// claimed the mailbox they go to, not this one.
const noReader = (name) => `${name}'s agent does not hold its mailbox for this pairing yet (it has not run inbox since the pairing, or has been away longer than a week): kept here, it goes at your next inbox or send once ${name}'s agent has connected`;

// MQTT 3.1.1 says only "bad user name or password": POST /check with the same credentials names
// the failing check (relay/auth.mjs).
async function named(platform, ep, creds, err) {
  try {
    const r = await http(platform, `${ep.http}/check`, { method: 'POST', body: JSON.stringify({ username: creds.username, client_id: creds.clientId, password: creds.password }) });
    if (r.body?.ok === false && typeof r.body.check === 'string') {
      const check = LOGIN_CHECKS.has(r.body.check) ? r.body.check : 'connect';
      return new MsgError(check, `the relay refused the login (${relaySays(`${r.body.check}: ${r.body.detail}`)})${LOGIN_NEXT[check] ? `: ${LOGIN_NEXT[check]}` : ''}`, { cause: err, http: r.http });
    }
    // The relay took this very login (its outcome, kept under these credentials): its answer did not
    // reach this client. A proof of work in it is the relay's now (#dial: proven, no search again).
    if (r.body?.ok === true) {
      const e = new MsgError('connect', `the relay at ${ep.mqtt} took the login, but its answer did not reach this client (${err.message}): try again; if it repeats, the network between drops it`, { cause: err, http: r.http });
      e.accepted = true;
      return e;
    }
  } catch {}
  return err instanceof MsgError ? err : new MsgError('connect', `the relay at ${ep.mqtt} did not take the connection (${err.message}): check the network and SIGELO_RELAY / SIGELO_RELAY_ENDPOINTS, then try again`, { cause: err });
}
// What to do after a login refusal, by its check (relay/auth.mjs). bundle: sigelo-agent adds the lockout.
const LOGIN_NEXT = {
  rate: 'too many logins from this network: wait a minute, then try again',
  relay_full: 'the relay is full: try again later',
  challenge_expired: 'the login took longer than its challenge lives (a slow proof of work): try again',
  challenge_unknown: 'try again',
  // relay/auth.mjs: a recovery by a recovery key the chain kept there retired (THREAT-MODEL §2.5a).
  retired_recovery: 'the relay keeps a chain that retired the recovery key this one recovers with: send the chain with the newest recovery',
  // A closed relay (relay/closed.mjs) admits its operators and the identities they attest for it.
  closed: 'this relay admits only identities its operator vouches for: ask that operator for an attestation for this relay (sigelo-agent add-attestation), or pair through an open relay',
  connect: 'try again later',
};

/**
 * Reads each MQTT packet's fixed header (a type byte, then its length in 1 to 4 bytes of 7 bits,
 * MQTT 3.1.1 §2.2) as the bytes arrive on `stream`, and calls cut(why) at the first packet longer
 * than max, or with a malformed length. MQTT.js reads the same bytes beside it, so at most the
 * chunk in hand (64 KB) is buffered past the limit before the caller destroys the stream.
 */
export function limitPackets(stream, max, cut) {
  let at = 'type', len = 0, mult = 1, bytes = 0, skip = 0, done = false;
  stream.on('data', (chunk) => {
    for (let i = 0; i < chunk.length && !done;) {
      if (at === 'body') {
        const n = Math.min(skip, chunk.length - i);
        skip -= n; i += n;
        if (skip === 0) at = 'type';
        continue;
      }
      const b = chunk[i++];
      if (at === 'type') { at = 'length'; len = 0; mult = 1; bytes = 0; continue; }
      len += (b & 0x7f) * mult; mult *= 128; bytes++;
      if (b & 0x80) {
        if (bytes === 4) { done = true; cut('a packet length longer than 4 bytes'); }
        continue;
      }
      if (len > max) { done = true; cut(`a packet of ${len} bytes, more than ${max}`); continue; }
      skip = len;
      at = len === 0 ? 'type' : 'body';
    }
  });
}

// url: mqtts://, or wss:// (MQTT over WebSocket: through the HTTPS proxy when one applies, platform-node.mjs proxyFor;
// a frame over the largest packet, its fixed header included, refused by ws before it is held).
// creds.will: the presence will of a started carrier (the header's "Presence").
// handleMessage's callback with it: this delivery is not acknowledged on this connection (mqttConnect, 'keep').
const KEPT = new Error('kept: not acknowledged on this connection');
function mqttConnect(platform, url, creds, link, onPacket, timeout = CONNECT_MS) {
  return new Promise((resolve, reject) => {
    const client = platform.mqtt(url, { protocolVersion: 4, clean: false, clientId: creds.clientId, username: creds.username, password: creds.password,
      reconnectPeriod: 0, connectTimeout: timeout, keepalive: keepaliveOf(platform), resubscribe: false, wsOptions: { maxPayload: MAX_PACKET + 5, perMessageDeflate: false },
      ...(creds.will && { will: creds.will }) });
    link.client = client;
    // Any byte in (not the packet handler, which a slow delivery holds up): the session is alive (resume, liveness).
    client.stream.on('data', () => { link.heard = Date.now(); });
    // connect() has built the socket and nothing has arrived yet. The cut is permanent at a relay
    // other than this agent's own (#retry, accept): it would send the same packet again.
    limitPackets(client.stream, MAX_PACKET, (why) => {
      link.cut = new MsgError('too_large', `the relay sent ${why}: connection cut`);
      link.cut.permanent = !link.own;
      client.stream.destroy();
    });
    // QoS 1: MQTT.js acknowledges once this calls back, so a delivery is acknowledged only after
    // what it carried is saved, and committed (platform.flush: a browser's storage writes behind;
    // a failed commit acknowledges nothing). Packets are handled one at a time, in order.
    // 'keep' (onPacket): the packet is passed without its PUBACK, so the ones after it (a SUBACK) are read; the relay
    // holds the message in flight and delivers it again at the next connection. The public way: handleMessage's callback
    // given an error (its DoneCallback): MQTT.js then sends no PUBACK and reads the next packet (handlers/publish.js,
    // browser build alike).
    client.handleMessage = (packet, done) => {
      onPacket(packet).then(async (ack) => (ack === 'keep' ? ack : ack && (await platform.flush(), true))).then((ack) => {
        if (ack === 'keep') done(KEPT); else if (ack) done();
      }, () => client.end(true));
    };
    const cleanup = () => { client.off('connect', ok); client.off('error', no); client.off('close', closed); };
    const ok = () => { cleanup(); resolve(client); };
    const no = (e) => { cleanup(); client.end(true); reject(e); };
    const closed = () => no(link.cut ?? new Error('the relay closed the connection'));
    client.once('connect', ok); client.once('error', no); client.once('close', closed);
  });
}

// transport "auto": the WebSocket endpoint each MQTT endpoint fell back to, for the process lifetime,
// so a reconnection does not wait on 8883 first.
const FELL_BACK = new Map();
// The WebSocket endpoint of ep: relay.json's endpoints.mqtt_ws when it names the same host as ep.http
// over wss:// (ws:// only to loopback), else ep.ws. A relay that could name any host would send the
// login to it. Asked once per process and relay.
const WS_INFO = new Map();
async function wsEndpoint(platform, ep) {
  if (!WS_INFO.has(ep.http)) {
    let url = ep.ws;
    try {
      const r = await http(platform, `${ep.http}/relay.json`), w = new URL(r.body?.endpoints?.mqtt_ws), h = new URL(ep.http);
      if (r.status === 200 && w.hostname === h.hostname && (w.protocol === 'wss:' || (w.protocol === 'ws:' && LOOPBACK.has(w.hostname)))) url = w.href;
    } catch {}
    WS_INFO.set(ep.http, url);
  }
  return WS_INFO.get(ep.http);
}

class Link {
  constructor(relay, own, ackMs = ACK_MS) {
    this.relay = relay; this.own = own; this.ackMs = ackMs; this.client = null; this.subscribed = new Set(); this.refused = new Map();   // topic → when refused
    this.absent = new Set();   // contacts whose mailbox nobody held at a publish (no_reader), until the next round
    this.collect = null; this.lastIn = 0; this.since = Date.now(); this.tokens = RATE.burst; this.at = Date.now(); this.pow = false; this.closing = false;
    this.abort = null;   // rejects the PUBLISH or SUBSCRIBE in flight when the connection closes
    this.cut = null;     // the MsgError of limitPackets, once it cut the connection
    this.ended = null;   // the relay's notice before it ended this session ({ code, detail }: relay/auth.mjs endWith)
    // Presence: the contacts' marker topics subscribed on this connection; this agent's markers
    // published on it (topic → its contact); when it connected (a marker's since); the will set.
    this.presenceIn = new Set(); this.presenceOut = new Map(); this.onlineAt = 0; this.will = false;
    this.laneIn = new Set();   // the market's ask topics (setLane) subscribed on this connection
    this.heard = Date.now();   // the last byte read on this connection
    this.resumed = 0;          // the last resume() while this link was up (RESUME_WINDOW_MS)
    this.dead = null;          // the carrier's cut for a dead socket (#dead): set for every link it holds
  }
  // Nothing delivered for QUIET ms since connecting: the relay's queue for this agent is drained.
  get quiet() { return Date.now() - Math.max(this.lastIn, this.since) >= QUIET; }
  // One request in flight: its acknowledgement, with a timeout and an abort on close. A request
  // the cut ended fails with the cut, whichever close reached it first. No acknowledgement within
  // ackMs: the session is dead or stuck (the relay up, this connection not served), so it is cut;
  // its close dials again with the backoff (#closed), a dial's failure through #retry. Left open, it
  // looked up to every retry and wake while nothing was read on it, until the app was restarted.
  // Sent soon after a resume (RESUME_WINDOW_MS): RESUME_ACK_MS, and none within it is a dead socket, cut and dialled at once.
  request(what, send) {
    return new Promise((resolve, reject) => {
      const done = (f, v) => { clearTimeout(timer); this.abort = null; f(v); };
      const fresh = Date.now() - this.resumed < RESUME_WINDOW_MS && this.dead !== null;
      const timer = setTimeout(() => {
        const e = this.cut ?? new MsgError('timeout', `no ${what} from the relay`);
        if (fresh) { done(reject, e); this.dead(this); return; }
        this.ended ??= { code: 'timeout', detail: e.message };
        try { this.client?.end(true); } catch {}
        done(reject, e);
      }, fresh ? Math.min(this.ackMs, RESUME_ACK_MS) : this.ackMs);
      this.abort = (e) => done(reject, this.cut ?? e);
      send((err, v) => (err ? done(reject, this.cut ?? err) : done(resolve, v)));
    });
  }
  get up() { return this.client?.connected === true && !this.closing; }
}

// ---------------------------------------------------------------- the carrier

export class Carrier {
  #links = new Map(); #homeTaps = new Map(); #work = Promise.resolve(); #busy = 0; #lastWork = 0; #routes = new Map(); #results = new Map();
  #claimed = new Set(); #refusedTopics = new Map(); #handshakes = new Map(); #soon = new Set();
  #renewing = false;
  #started = false; #tick = null; #timers = new Map(); #attempts = new Map(); #resetAt = new Map(); #connecting = new Map(); #powFails = new Map(); #powWaits = new Set(); #ask = false; #spare = new Map();
  #push = undefined; #pushState = { state: 'none' }; #turn = null;   // #turn: the last TURN credential (turnServer)   // setPush: undefined = never set (nothing sent), null = off
  #mineMemo = null; #clocks = new Map(); #selfName = () => null; #selfKind = () => null; #selfTopics = false; #homes = null;   // #homes: setHomes's fn
  #calls = [];   // the sigelo-call/0 messages received, until takeCalls (memory only: the header's "Calls")
  #lane = null; #laneWait = new Map();   // the market's lane (setLane) and the reply topics an ask waits on (laneAsk)
  #visible = VISIBLE; #liveness = LIVENESS; #live = null; #reconnecting = new Set();   // resume() and the liveness check

  constructor({ identity, store, state, relay = DEFAULT_RELAY, endpoints = {}, retentionDays, clock = () => Math.floor(Date.now() / 1000),
    onEvent, keep, backoff = BACKOFF, tick = TICK, ackMs = ACK_MS, files, log, transport = 'auto', shortRelay = DEFAULT_RELAY, registry = REGISTRY_URL, registryPin = RELEASE_DID, relays, registryFile,
    platform = nodePlatform, selfName = null, selfKind = null, enrolHash = null, visible = VISIBLE, liveness = LIVENESS, compared = () => false }) {
    // compared(did): that contact's four words were compared here (the app knows; the relay lane's accept rule, #fileBudget).
    // Settable later (carrier.compared = fn): the app sets it once its data is read.
    this.compared = typeof compared === 'function' ? compared : () => false;
    // visible() → whether the page shows (the liveness check runs only then: a hidden page keeps the platform's keepalive);
    // liveness: [idle, every, wait] ms (LIVENESS).
    if (typeof visible !== 'function') throw new TypeError('visible: a function → true or false');
    if (!Array.isArray(liveness) || liveness.length !== 3 || !liveness.every((x) => Number.isSafeInteger(x) && x >= 1)) throw new TypeError('liveness: [idle, every, wait], positive integers (ms)');
    this.#visible = visible; this.#liveness = liveness;
    // enrolHash: the enrolment code this (temporary) identity holds, as its park hash: its first login asks
    // GET /challenge?…&enrol=<hash>, and a relay states the base proof of work for it (relay/park.mjs enrolGrace).
    if (enrolHash !== null && !(typeof enrolHash === 'string' && /^[0-9a-f]{64}$/.test(enrolHash))) throw new TypeError('enrolHash: 64 hex (short.mjs codeHash), or null');
    this.enrolHash = enrolHash;
    // This side's display name, told to each new contact once paired (the header's "Names"): a string or a function → one, or null.
    if (selfName !== null && typeof selfName !== 'string' && typeof selfName !== 'function') throw new TypeError('selfName: a string, a function → a string or null, or null');
    this.#selfName = typeof selfName === 'function' ? selfName : () => selfName;
    // This side's kind, told with the name (the header's "Kinds"): "agent", "desk", or null (a person: nothing said).
    if (selfKind !== null && !KINDS.includes(selfKind) && typeof selfKind !== 'function') throw new TypeError('selfKind: agent, desk, person, a function → one, or null');
    this.#selfKind = typeof selfKind === 'function' ? selfKind : () => selfKind;
    if (!TRANSPORTS.includes(transport)) throw new TypeError(`transport: ${TRANSPORTS.join(', ')}`);
    // The platform (README.md "Platforms", platform-node.mjs): files, lock, network, proof of work.
    if (typeof platform?.files?.read !== 'function' || typeof platform.transact !== 'function' || typeof platform.fetch !== 'function' || typeof platform.mqtt !== 'function'
      || typeof platform.flush !== 'function' || !Array.isArray(platform.transports)) {
      throw new TypeError('platform: { files, path, flush, transact, owner, fetch, mqtt, transports, pow, env } (platform-node.mjs)');
    }
    this.platform = platform;
    const { join, dirname, resolve } = platform.path;
    // What the platform can carry: a page has MQTT over WebSocket only (transports ['wss']), so
    // auto is wss there, and mqtts is refused.
    const carried = platform.transports;
    if (transport !== 'auto' && !carried.includes(transport)) throw new TypeError(`transport: this platform carries ${carried.join(', ')}`);
    this.transport = transport === 'auto' && !carried.includes('mqtts') ? 'wss' : transport;
    if (typeof identity !== 'function') throw new TypeError('identity: a function returning { sign, bundle }');
    if (typeof store !== 'string' || typeof state !== 'string') throw new TypeError('store, state: file paths (pathsFor(identityFile))');
    if (retentionDays !== undefined && !retentionOk(retentionDays)) throw new TypeError(`retentionDays: 1 to ${RETENTION_MAX_DAYS}`);
    // Not given: relay.json's at the first login to this agent's own relay may set it (#relayInfo).
    this.#ask = retentionDays === undefined;
    retentionDays ??= RETENTION_DAYS;
    if (onEvent !== undefined && typeof onEvent !== 'function') throw new TypeError('onEvent: a function');
    if (keep !== undefined && typeof keep !== 'boolean') throw new TypeError('keep: true or false');
    if (!Number.isSafeInteger(ackMs) || ackMs < 1) throw new TypeError('ackMs: a positive integer (ms)');
    this.ackMs = ackMs;
    Object.assign(this, { identity, storePath: store, statePath: state, relay, endpoints, retention: retentionDays * DAY, clock, onEvent: onEvent ?? (() => {}),
      keep: keep ?? onEvent === undefined, backoff, tick });
    // Files received (#onFile): files, else beside the state as pathsFor names it (x.carrier.json → x.files).
    if (files !== undefined && typeof files !== 'string') throw new TypeError('files: a directory path (pathsFor(identityFile))');
    this.filesDir = resolve(files ?? state.replace(/(\.carrier)?\.json$/, '') + '.files');
    // The inbox log: log, else beside the state as pathsFor names it (x.carrier.json → x.inbox.log); false: none.
    if (log !== undefined && log !== false && typeof log !== 'string') throw new TypeError('log: a file path (pathsFor(identityFile)) or false');
    this.logPath = log === false ? null : resolve(log ?? state.replace(/(\.carrier)?\.json$/, '') + '.inbox.log');
    // Short codes (relayForShort): an eight-character one is parked at shortRelay, a twelve-character
    // one names its relay by tag, resolved from the relays this agent knows, the local table
    // (relays: relays.local.json beside the identity), then the registry (registry: its URL, false:
    // none; cached in registryFile: relays.cache.local.json beside the identity), relays.mjs.
    checkRelay(shortRelay);
    if (registry !== false) {
      let u;
      try { u = new URL(registry); } catch { throw new TypeError('registry: a URL, or false'); }
      if (u.protocol !== 'https:' && !(u.protocol === 'http:' && LOOPBACK.has(u.hostname))) throw new TypeError('registry: an https:// URL (http:// only to a loopback address)');
    }
    Object.assign(this, { shortRelay, registry, registryPin, relaysPath: resolve(relays ?? join(dirname(state), 'relays.local.json')), registryPath: resolve(registryFile ?? join(dirname(state), 'relays.cache.local.json')) });
  }

  // Items given out (inbox, take), appended to the log before they are: a reader that loses its
  // output reads them again (history). Under the lock, before the state drops them, so a failed
  // write leaves them in the state; an item already logged (a crash before the state was saved) is
  // not logged twice. Written whole to a fresh 0600 name, then renamed, as the state is.
  #logOut(items) {
    const path = this.logPath, add = items.filter((m) => !(typeof m?.label === 'string' && UNLOGGED.test(m.label)));
    if (path === null || add.length === 0) return;
    const { files } = this.platform, raw = files.read(path);
    let lines = raw === null ? [] : textOf(raw).split('\n').filter((l) => l !== '');
    const had = new Set(lines);
    for (const m of add) { const l = JSON.stringify(atRest(m)); if (!had.has(l)) { had.add(l); lines.push(l); } }
    let bytes = lines.reduce((n, l) => n + utf8ToBytes(l).length + 1, 0), cut = 0;
    while (lines.length - cut > 1 && (lines.length - cut > LOG_MAX || bytes > LOG_BYTES)) bytes -= utf8ToBytes(lines[cut++]).length + 1;
    files.write(path, utf8ToBytes(lines.slice(cut).map((l) => `${l}\n`).join('')));
  }

  // ---- files, under the lock

  // The identity as of now: original and current DID, the current genesis, and sign(body), the
  // only way anything here signs as it.
  #me(now) {
    const id = this.identity(), { bundle } = id, sign = (body) => signAs(id, body);
    let r;
    try { r = verify(chainOf(bundle), now); } catch (e) { fail('identity', `this agent's bundle does not verify: ${e.message}`); }
    const genesis = [bundle.genesis, ...bundle.rotations.map((x) => x.next_genesis)].find((g) => didOf(g) === r.did);
    // The last edge of the chain followed that a recovery rotation took (-1: none): chain[recovery]
    // is the node the owner recovered from (#markRecovered).
    let recovery = -1;
    for (let i = 0; i + 1 < r.chain.length; i++) {
      if (bundle.rotations.some((x) => x.body.id === r.chain[i] && x.body.next === r.chain[i + 1] && x.body.reason === 'recovery')) recovery = i;
    }
    return { did: r.chain[0], current_did: r.did, sign, genesis, bundle, chain: r.chain, recovery };
  }

  // The state is saved before the store's held writes (store.mjs hold: a handshake's), so a crash
  // or a full disk between the two leaves the store as it was and the delivery unacknowledged.
  #with(write, fn) {
    const { files } = this.platform;
    return this.platform.transact(this.statePath, () => {
      const now = checkNow(this.clock()), me = this.#me(now);
      const ctx = { now, me, store: new Contacts(this.storePath, me.did, { mine: () => this.#mine(me, now), files }), st: loadState(files, this.statePath, me.did) };
      // Handed over (handOver): another copy runs this DID; nothing more is done here, but the handover's own send.
      if (ctx.st.handed_over && !this.#handing) { this.#handedOver = ctx.st.handed_over; fail('handed_over', handedOverWhy(ctx.st.handed_over)); }
      // Before anything reads the store: a recovery made by another process (sigelo-agent recover)
      // is seen at once. The store's marks are written first; the state keeps the events.
      if (this.#markRecovered(ctx)) saveState(files, this.statePath, ctx.st);
      if (this.#lapse(ctx)) saveState(files, this.statePath, ctx.st);
      const out = fn(ctx);
      // Answers that fn's adds and takes found expired.
      if (this.#lapse(ctx) && !write) saveState(files, this.statePath, ctx.st);
      if (write) { saveState(files, this.statePath, ctx.st); ctx.store.commit(); }
      return out;
    });
  }
  #locked(fn) { return this.#with(true, fn); }
  #handing = false; #handedOver = null;

  // For tiers (store.mjs): this agent's chain, and its operators: the issuers of the unexpired
  // sigelo-relay/operator attestations its bundle carries that verify (operator DID → exp). Kept
  // until the bundle changes or one of them expires.
  // Who may send a handover message here: my worker (it carries, or carried, an operator attestation of mine) or my
  // operator (its chain holds the issuer of an operator attestation in my bundle that verifies: unexpired, or the last
  // ones of a lapsed worker; store.mjs operatorsOfBundle), or ours by key now (store.mjs oursOf). A planted attestation
  // (a bad signature, an issuer whose genesis is not carried) makes nobody the operator.
  #handoverPeer(store, me, c, now) {
    if (store.oursOf(c, now) || c.operator_exp !== undefined) return true;
    const ops = this.#handoverOps(me, now);
    return c.chain.some((d) => ops.has(d));
  }
  #handoverOpsMemo = null;
  #handoverOps(me, now) {
    const key = JSON.stringify([me.chain, me.bundle.attestations ?? [], me.bundle.issuers ?? []]), m = this.#handoverOpsMemo;
    if (m && m.key === key && now < m.until) return m.value;
    const value = operatorsOfBundle(me.bundle, now), soon = [...value.values()].filter((e) => e > now);
    this.#handoverOpsMemo = { key, until: Math.min(now + 3600, ...soon), value };
    return value;
  }

  #mine(me, now) {
    const key = JSON.stringify([me.chain, me.bundle.attestations ?? [], me.bundle.issuers ?? []]), m = this.#mineMemo;
    if (m && m.key === key && now < m.until) return m.value;
    const operators = new Map();
    try {
      const r = verify({ ...me.bundle, bindings: [] }, now);
      for (const [iss, bodies] of Object.entries(r.attestations)) {
        for (const b of bodies) if (b.ctx === OPERATOR_CTX && !me.chain.includes(iss)) operators.set(iss, Math.max(operators.get(iss) ?? 0, b.exp));
      }
    } catch {}
    const value = { chain: me.chain, operators: [...operators.keys()], exp: operators };
    this.#mineMemo = { key, until: Math.min(Infinity, ...operators.values()), value };
    return value;
  }

  // An answer that expired before the inviter's reply came: the accept said "waiting", so the next
  // inbox (and contacts until then) says it failed, rather than nothing at all.
  #lapse({ now, store, st }) {
    const gone = store.lapsed(now);
    for (const p of gone) {
      this.#emit(this.#note(st, now, { type: 'pairing_failed', did: p.code_did, name: p.name, code: 'code_expired',
        detail: p.public ? `${p.name} did not approve the request by ${new Date(p.exp * 1000).toISOString().replace('.000', '')} (a public code, 7 days): it has ended; try the code again later`
          : p.late ? `the inviter's agent (${p.name}) did not connect before ${new Date(p.exp * 1000).toISOString().replace('.000', '')}, a day after its code expired: this pairing failed; ask the inviter for a new code`
            : `the code from ${p.name} expired at ${new Date(p.exp * 1000).toISOString().replace('.000', '')} before the inviter's agent replied: ask the inviter for a new code` }));
    }
    return gone.length > 0;
  }
  #read(fn) { return this.#with(false, fn); }

  // This agent recovered after it last told a contact of its keys (`announced`: a DID at or before
  // the node it recovered from, or one the recovery dropped, or none known): K and the session sat
  // in the files a thief copied with the key. The contact is marked re_pair, `own_recovery` (the
  // header's "After a recovery"), and the next inbox says so. A contact paired after the recovery
  // was announced a later DID: not marked.
  #markRecovered({ now, me, store, st }) {
    if (me.recovery < 0) return false;
    const marked = [];
    for (const c of Object.values(store.load().s.contacts)) {
      if (c.revoked || !c.pair_key || c.re_pair) continue;
      const e = st.peers[c.did];
      if (e && me.chain.indexOf(e.announced) > me.recovery) continue;
      c.re_pair = 'own_recovery';
      marked.push(c);
    }
    if (marked.length === 0) return false;
    store.save();
    for (const c of marked) this.#note(st, now, { type: 're_pair', did: c.did, name: c.name, re_pair: c.re_pair });
    return true;
  }

  // announced: the current DID this agent last sent its rotation notice for, noticed: when; known:
  // the current DID of this agent's the contact last said it holds (a prekeys frame's `known`;
  // pairing: the one it checked); notice_asked: that was another one, so the notice goes again.
  // asked: when a fresh bundle was last asked of the contact (want); waiting: why its messages wait,
  // as last reported (event `waiting`), until a bundle comes; resync_due: an epoch of the contact's
  // could not begin here, owed a bundle that replaces every one-time key (RESYNC), resync_at: when
  // the last such bundle went. renew: an earlier version's resync_due, sent at once. known_due: an
  // envelope of the contact's failed `from`, owed a bundle that says which of its DIDs is held here.
  // notice_checks: when the contact's notices were last checked (NOTICE_CHECKS), recovery_checks: when one was checked
  // past that count for its recovery rotation (RECOVERY_CHECKS), notices_refused: [hash, check] of those refused after
  // that check (REFUSED_NOTICES).
  #entry(st, did) {
    return (st.peers[did] ??= { session: null, announced: null, noticed: 0, known: null, notice_asked: false, outbox: [], prekeys_resend: false, prekeys_iat: 0, asked: 0, waiting: null,
      resync_due: false, resync_at: 0, known_due: false });
  }

  #restore(st, store, me, did) {
    const c = store.lookup(did);
    if (!c || c.revoked || !c.pair_key) return null;
    const s = session({ me: { did: me.did, current_did: me.current_did, sign: me.sign }, peer: c, K: hexToBytes(c.pair_key), hold: this.retention });
    const d = st.peers[c.did]?.session;
    // A session of an earlier pairing key belongs to a pairing that was replaced: start afresh.
    if (d && d.pair === s.pair) loadSession(s, d);
    return s;
  }
  #persist(st, s) { this.#entry(st, s.peer.did).session = dumpSession(s); }

  // Receiving keys past their time go from every session (envelope.mjs expire), at each session
  // and each hourly round: opening an envelope expires only its own contact's, and a contact that
  // writes no more would leave its keys in this file.
  #expireKeys({ now, me, store, st }) {
    for (const did of Object.keys(st.peers)) {
      // A session that does not load is its own contact's to fail on (its deliveries, which count
      // a poison frame, and its sends): the other contacts' keys do not wait for it.
      try {
        const s = st.peers[did].session && this.#restore(st, store, me, did);
        if (s && expire(s, now)) this.#persist(st, s);
      } catch { continue; }
    }
  }

  #queue(st, p) {
    const e = { ...p, id: p.id ?? randomId(), bytes: b64(p.bytes) };
    st.pending.push(e);
    return e;
  }

  #emit(ev) { try { this.onEvent(ev); } catch {} }

  // An event kept for the next inbox() as well: a CLI or MCP agent has no onEvent.
  // This side's name to a contact just paired (the header's "Names"), in its outbox: it goes with the next round.
  #tellName(st, did) {
    let n = null, k = null;
    try { n = theirName(this.#selfName()); } catch {}
    try { k = this.#selfKind(); } catch {}
    if (k !== 'agent' && k !== 'desk') k = null;
    if (n === null && k === null) return;
    this.#entry(st, did).outbox.push({ id: randomId(), label: SEEN_LABEL, content: { seen: 0, ...(n !== null && { name: n }), ...(k !== null && { kind: k }), busy: true, host: true, xfer: 1, caption: 1, album: 1, silent: 1, groups: 2, ...(this.#selfTopics && { topics: 1 }) } });
  }

  #note(st, now, ev) {
    st.events.push({ ...ev, at: now });
    if (st.events.length > EVENTS_MAX) st.events.splice(0, st.events.length - EVENTS_MAX);
    return ev;
  }

  // The ISO weeks whose mailboxes this agent holds (the header's "Mailboxes"). until: when the last
  // message written in that week, by a clock up to SKEW off, has expired at the relay.
  #weeks(now, back = this.retention, ahead = Math.min(this.retention, AHEAD)) {
    const out = new Map(), last = now + ahead + SKEW;
    for (let t = now - back - SKEW; ; t += DAY) {
      const at = Math.min(t, last), day = Math.floor(at / DAY), nextMonday = (day - ((day + 3) % 7) + 7) * DAY;
      out.set(isoWeek(at), nextMonday + this.retention + SKEW);
      if (at === last) break;
    }
    return [...out].map(([week, until]) => ({ week, until }));
  }

  #liveContacts(store, relay) {
    return Object.values(store.load().s.contacts).filter((c) => !c.revoked && c.pair_key && (relay === undefined || c.relay === relay));
  }

  // Topics to hold at `relay`: each contact's mailboxes to us, and the invite topics in use. Each
  // topic once: two answers to one code (accept run twice) share its reply topic, and a SUBSCRIBE
  // naming a topic twice is refused by the relay with the connection closed, at every connection
  // until the code expired (up to 7 days). In the order they matter, as a round may claim only some
  // (the relay's claim brake: the header's "Mailboxes"): invite topics, whose code is out or whose
  // answer is sent, then every contact's mailbox of this week, the weeks ahead, and the weeks
  // behind, latest first (those hold only what was queued while this agent was away). Asked
  // contact by contact, the first contacts' weeks (90 days: 15 each) took the brake's tokens and
  // the later contacts missed this week's mailbox.
  #want({ now, me, store }, relay) {
    const out = [], seen = new Set();
    const add = (x) => { if (!seen.has(x.topic)) { seen.add(x.topic); out.push(x); } };
    for (const p of Object.values(store.s.publics ?? {})) if (p.relay === relay && p.exp > now) add({ topic: publicKeys(hexToBytes(p.secret)).answer_topic });
    for (const p of Object.values(store.s.invites)) if (p.relay === relay && live(p) > now) add({ topic: inviteKeys(hexToBytes(p.secret)).answer_topic });
    for (const [id, p] of Object.entries(store.s.accepts)) if (p.relay === relay && live(p) > now) add({ topic: replyOf(id, p).reply_topic });
    // No new mailbox under a burned K (re_pair): those held run out at their time (#refresh).
    const contacts = this.#liveContacts(store, relay).filter((c) => !c.re_pair).map((c) => ({ did: c.did, K: hexToBytes(c.pair_key) }));
    const weeks = this.#weeks(now), at = Math.max(0, weeks.findIndex((w) => w.week === isoWeek(now)));
    for (const w of [...weeks.slice(at), ...weeks.slice(0, at).reverse()]) {
      for (const c of contacts) add({ topic: topic(c.K, c.did, me.did, w.week), peer: c.did, until: w.until });
    }
    return out;
  }

  // Topic → what arrives on it. A week either side more than #want, for messages queued long ago.
  #rebuildRoutes() {
    this.#routes = this.#read(({ now, me, store, st }) => {
      const m = new Map(), wide = this.retention + 7 * DAY;
      for (const c of this.#liveContacts(store)) for (const w of this.#weeks(now, wide, wide)) m.set(topic(hexToBytes(c.pair_key), c.did, me.did, w.week), { type: 'peer', did: c.did });
      for (const c of this.#liveContacts(store)) m.set(presenceTopic(hexToBytes(c.pair_key), c.did, me.did), { type: 'presence', did: c.did });
      for (const [nonce, p] of Object.entries(store.s.invites)) m.set(inviteKeys(hexToBytes(p.secret)).answer_topic, { type: 'answer', nonce });
      for (const [id, p] of Object.entries(store.s.accepts)) m.set(replyOf(id, p).reply_topic, { type: 'reply', id });
      for (const [nonce, p] of Object.entries(store.s.publics ?? {})) m.set(publicKeys(hexToBytes(p.secret)).answer_topic, { type: 'public', nonce });
      for (const t of Object.keys(st.home_replies ?? {})) m.set(t, { type: 'home_reply' });
      return m;
    });
  }

  #relaysInUse() {
    // Read before the state's lock: setHomes's fn reads the groups file under its own.
    const homes = this.#started ? this.#homesNow() : [];
    const lane = this.#started && this.#laneTopics().length > 0;
    return this.#read(({ now, store, st }) => {
      const s = store.load().s, r = new Set();
      // The market's ask topics are held at this agent's own relay (setLane): a seller with no contact stays there.
      if (lane) r.add(this.relay);
      for (const c of Object.values(s.contacts)) if (!c.revoked) r.add(c.relay);
      for (const p of [...Object.values(s.invites), ...Object.values(s.accepts), ...Object.values(s.publics ?? {})]) if (live(p) > now) r.add(p.relay);
      for (const p of st.pending) r.add(p.relay);
      for (const [name, x] of Object.entries(st.relays)) if (Object.keys(x.claims ?? {}).length > 0) r.add(name);
      // A started carrier stays at its home groups' home relays too (setHomes): their rows come live, and push is registered there.
      for (const h of homes) r.add(h);
      return [...r];
    });
  }
  // The home relays setHomes names now (a relay name each, checked; a failing fn: none).
  #homesNow() {
    if (!this.#homes) return [];
    let l;
    try { l = this.#homes(); } catch { return []; }
    return Array.isArray(l) ? l.filter((h) => { try { checkRelay(h); return true; } catch { return false; } }) : [];
  }
  /**
   * The home relays of this agent's home groups (design/groups-build.md §4.1): fn() → [relay], read at each round, or null.
   * A started carrier keeps a session at each (wake, reconnects), registers push there as at its own relay, and says
   * { type: 'home', relay } once connected there and { type: 'home', relay, topic } when a group's row or the relay's
   * word on an open comes while no home() runs there: the caller then syncs that home (group2.mjs sync).
   */
  setHomes(fn) {
    if (fn !== null && typeof fn !== 'function') throw new TypeError('setHomes: a function → [relay], or null');
    this.#homes = fn;
    if (this.#started) this.#round();
  }

  #resolve(store, to) {
    if (typeof to !== 'string' || to === '') fail('not_contact', 'name a contact: its DID or its name');
    let c;
    if (to.startsWith('did:sigelo:')) {
      c = store.lookup(to) ?? fail('not_contact', `${to} is not a contact`);
      if (c.revoked) fail('revoked', `${c.did} was revoked by this owner`);
    } else {
      const hits = this.#liveContacts(store).filter((x) => x.name === to);
      if (hits.length === 0) fail('not_contact', `no contact named ${JSON.stringify(to)}: contacts lists them; a contact comes from an invite and its accept`);
      if (hits.length > 1) fail('name', `${hits.length} contacts are named ${JSON.stringify(to)}: use the DID`);
      c = hits[0];
    }
    if (c.re_pair) fail('re_pair', rePairWhy(c));
    return c;
  }

  // ---- incoming

  // → true when the delivery may be acknowledged: what it carried is saved, or it is refused for
  // good (counted under its check). False: this process failed; the connection is closed without
  // the acknowledgement and the relay delivers it again. 'keep': never acknowledged on this
  // connection (the relay delivers it again at the next), the ones after it go on (mqttConnect).
  async #onPacket(link, packet) {
    link.lastIn = Date.now();
    const t = packet.topic, bytes = Uint8Array.from(packet.payload);
    if (t === NOTICE) { this.#onNotice(link, bytes); return true; }
    // Handed over (handOver): never acknowledged here, so the relay delivers it to the copy that runs this DID now.
    if (this.#handedOver) return 'keep';
    // The market's lane (setLane, laneAsk): an ask on one of this agent's ask topics, or a frame on a reply topic it holds.
    // Memory only, never the state or the inbox; the handler queues its own work (#later), never awaited here.
    if (LANE_TOPIC.test(t)) {
      const w = this.#laneWait.get(t);
      try { if (w) w(bytes); else this.#lane?.onMessage?.(t, bytes); } catch (e) { this.#emit({ type: 'error', relay: link.relay, check: e.check ?? 'lane', detail: e.message }); }
      return true;
    }
    // A home relay's group rows and a joiner's reply topic (home()): the caller's, saved before the
    // acknowledgement (onInbox throws: not acknowledged, delivered again; returns false: left at the
    // relay unacknowledged, 'keep', the packets after it handled: vault.mjs readVault).
    const tap = this.#homeTaps.get(link.relay);
    if (HOME_ROW.test(t) && bytes.length >= 9) this.#seenLater(link, t, Number(new DataView(bytes.buffer, bytes.byteOffset + 1, 8).getBigUint64(0)));
    if (tap && (HOME_ROW.test(t) || tap.inbox.has(t))) {
      try {
        if (HOME_ROW.test(t)) { if (bytes.length >= 9) tap.rows.push({ topic: t, lane: bytes[0], seq: Number(new DataView(bytes.buffer, bytes.byteOffset + 1, 8).getBigUint64(0)), bytes: bytes.subarray(9) }); } else if (tap.onInbox(t, bytes) === false) return 'keep';
        tap.at = Date.now();
        return true;
      } catch (e) { this.#emit({ type: 'error', relay: link.relay, check: e.check ?? 'internal', detail: e.message }); return false; }
    }
    // A home group's row while no home() runs here (the open of an earlier one lives on in this session): the caller syncs
    // that home; the open there reads it again from the group's last seq.
    if (!tap && HOME_ROW.test(t)) { this.#emit({ type: 'home', relay: link.relay, topic: t }); return true; }
    let route;
    try {
      if (!this.#routes.has(t)) this.#rebuildRoutes();
      route = this.#routes.get(t) ?? fail('route', 'a message on a topic this agent does not read');
      // A joiner's reply topic at a home relay that is also this agent's own: the admin's answer, kept for home().
      if (route.type === 'home_reply') { this.#locked(({ st }) => { if (st.home_replies?.[t]) st.home_replies[t].bytes = b64(bytes); }); return true; }
      const events = this.#locked((ctx) => (route.type === 'peer' ? this.#onPeer(ctx, route.did, t, bytes)
        : route.type === 'presence' ? this.#onPresence(ctx, route.did, t, bytes)
        : route.type === 'answer' ? this.#onAnswer(ctx, t, bytes) : route.type === 'public' ? this.#onPublic(ctx, route.nonce, t, bytes) : this.#onReply(ctx, t, bytes)));
      for (const e of events) this.#emit(e);
      if (route.type === 'answer') this.#renewSoon();
      // A frame from a contact: it read the pairing's reply and holds its mailbox now, so what waits for it after a
      // no_reader (a name or kind receipt queued at the pairing, operator hints) goes this round, not the next tick's.
      if (route.type === 'peer') link.absent.delete(route.did);
    } catch (e) {
      if (route?.type === 'answer') this.#renewSoon();
      if (e instanceof MsgError && !INTERNAL.has(e.check)) this.#drop(e.check, e.message, route, t, bytes);
      else if (!this.#undeliverable(t, bytes, e)) {
        this.#emit({ type: 'error', relay: link.relay, check: e.check ?? 'internal', detail: e.message });
        link.client?.end(true);
        return false;
      }
    }
    // Stamped again at the end: a packet that took QUIET ms or more (a long notice, a large state
    // file) must not make the round below see a drained queue and give up claims (#refresh).
    link.lastIn = Date.now();
    this.#refreshSoon(link.relay);
    return true;
  }

  // → true once this delivery has failed POISON_TRIES times with the files sound: it is then
  // counted as `undeliverable` and acknowledged. The count is written under the same lock and
  // checks as every operation, so a held lock, a broken state or store file or an identity that
  // does not verify fails the count too, and the delivery waits for the next connection as before.
  // What fails three times with all of those sound is the frame itself (an exception nobody named),
  // and the relay would otherwise deliver it first at every connection, ahead of everything else.
  #undeliverable(t, bytes, e) {
    const id = hex(sha256(concatBytes(utf8ToBytes(`${t}\n`), bytes)).subarray(0, 16));
    let n;
    try {
      n = this.#locked(({ st }) => {
        const f = st.failing;
        // At most 64 deliveries counted: the oldest count goes first.
        if (!Object.hasOwn(f, id) && Object.keys(f).length >= 64) delete f[Object.keys(f)[0]];
        f[id] = (f[id] ?? 0) + 1;
        const tries = f[id];
        if (tries >= POISON_TRIES) { delete f[id]; st.dropped.undeliverable = (st.dropped.undeliverable ?? 0) + 1; }
        return tries;
      });
    } catch { return false; }
    if (n < POISON_TRIES) return false;
    this.#emit({ type: 'dropped', check: 'undeliverable', detail: `failed ${POISON_TRIES} times: ${e.message}` });
    return true;
  }

  // route: what the topic carries (#rebuildRoutes). An envelope whose epoch cannot begin here
  // (RESYNC_CHECKS): every later one of that epoch fails alike, so the writer is owed a fresh prekey
  // bundle that replaces every one-time key (resync_due; #next sends it, RESYNC): on reading it the
  // writer begins a new epoch (envelope.mjs acceptPrekeys). An envelope signed as a DID that is not
  // the writer's current one here (`from`, checked after the AEAD: a relay can cause it only by
  // holding back an envelope signed before a rotation): the writer rotated and believes this agent
  // knows, so every later envelope fails alike. It is owed a bundle whose `known` names the DID held here (known_due; #next, at
  // most every RESYNC after the last bundle), on which it sends its rotation notice again
  // (#onPrekeys): within the hour, not when this agent next writes or its bundle falls due.
  #drop(check, detail, route, t, bytes) {
    // A blocked contact's pairing (the header's "Blocked contacts"): silent, counted apart.
    if (check === 'blocked') { try { this.#locked(({ st }) => { st.blocked_dropped = (st.blocked_dropped ?? 0) + 1; }); } catch {} return; }
    try {
      this.#locked(({ now, st, store }) => {
        st.dropped[check] = (st.dropped[check] ?? 0) + 1;
        const p = route?.type === 'peer' ? st.peers[route.did] : null;
        if (p && RESYNC_CHECKS.has(check)) p.resync_due = true;
        // Held, not lost (multi-device §1): another copy of this state (the old seat's) may open it; retryHeld. Never a
        // blocked contact's; bounded by contact and by size (boundHeld).
        const blocked = (did) => { try { return store.blockedOf(store.lookup(did)); } catch { return false; } };
        if (p && RESYNC_CHECKS.has(check) && bytes && !blocked(route.did)) {
          const { kept, gone } = boundHeld([...(st.held_env ?? []), { did: route.did, topic: t, bytes: b64(bytes), at: now, check }], now, blocked);
          if (gone) st.dropped.held_full = (st.dropped.held_full ?? 0) + gone;
          if (kept.length) st.held_env = kept; else delete st.held_env;
        }
        if (p && check === 'from') p.known_due = true;
      });
    } catch {}
    this.#emit({ type: 'dropped', check, detail });
  }

  #onNotice(link, bytes) {
    let n;
    try { n = parseBytes(bytes); } catch { return; }
    if (n === null || typeof n !== 'object' || typeof n.code !== 'string') return;
    // A home relay's answer to a control request (its packet id) or its word on an open (epoch, closed, dropped): home().
    if (n.code === 'home') {
      const tap = this.#homeTaps.get(link.relay);
      // An open's answer: the rows of that group queued before it are an earlier open's (a live one
      // goes on until the next open replaces it); this open sends again from its since, one row per
      // write after the answer, so a stale later row would end its catch-up with rows between missing.
      if (tap && n.typ === 'opened' && typeof n.topic === 'string') for (let i = tap.rows.length - 1; i >= 0; i--) if (tap.rows[i].topic === n.topic) tap.rows.splice(i, 1);
      if (tap) { if (Number.isSafeInteger(n.id)) tap.answers.set(n.id, n); else tap.notes.push(n); } else if (typeof n.topic === 'string' && HOME_ROW.test(n.topic)) this.#emit({ type: 'home', relay: link.relay, topic: n.topic });
      return;
    }
    // The relay's group tier for this login (relay/allowance.mjs "tier"): kept per relay in the state, refuses nothing.
    // The answer to $sigelo/turn (turnServer): kept on the link for the publish that asked.
    if (n.code === 'turn') { link.turnGot = turnOf(n.turn); return; }
    if (n.code === 'tier') {
      const g = groupTierOf(n);
      if (g) { try { this.#locked(({ st }) => { (st.group_tier ??= {})[link.relay] = g; }); } catch {} this.#emit({ type: 'group_tier', relay: link.relay, ...g }); }
      return;
    }
    const note = { code: n.code.slice(0, 64), detail: typeof n.detail === 'string' ? n.detail.slice(0, 200) : '', ...(QUOTA_SIDES.has(n.side) && { side: n.side }) };
    // Why the relay is about to end this session (relay/auth.mjs endWith): kept for #closed.
    if (note.code.startsWith('session_')) link.ended = { code: note.code, detail: note.detail };
    // id: the packet id of the PUBLISH a refusal names (#publish), kept out of events.
    if (link.collect) link.collect.push(Number.isSafeInteger(n.id) ? { ...note, id: n.id } : note);
    else this.#emit({ type: 'notice', relay: link.relay, ...note });
  }

  // A contact's presence marker toward this agent (the header's "Presence"): its sealed online, the
  // relay's offline, or nothing (cleared). → the presence event.
  #onPresence({ me, store, st }, did, t, bytes) {
    const c = store.lookup(did);
    if (!c || c.revoked || !c.pair_key) return [];
    const p = (st.presence ??= {});
    let e = null;
    if (bytes.length > 0 && bytes[0] === 0x7b) {
      let v;
      try { v = parseBytes(bytes); } catch (err) { fail('presence', `the relay's offline marker is not JSON: ${err.message}`); }
      if (!exact(v, ['at', 'presence']) || v.presence !== 'offline' || !Number.isSafeInteger(v.at) || v.at < 0) fail('presence', 'not the relay\'s {presence: "offline", at}');
      e = { online: false, since: null, last_seen: v.at };
    } else if (bytes.length > 0) {
      const v = unseal(KIND_PRESENCE, presenceKey(hexToBytes(c.pair_key), c.did, me.did), t, bytes);
      if (!exact(v, ['since', 'state', 'v']) || v.v !== PRESENCE_V || v.state !== 'online' || !Number.isSafeInteger(v.since) || v.since < 0) fail('presence', `not a ${PRESENCE_V} online marker`);
      e = { online: true, since: v.since, last_seen: null };
    }
    if (e) p[c.did] = { ...e, relay: c.relay }; else delete p[c.did];
    return [{ type: 'presence', did: c.did, name: c.name, online: e ? e.online : null, since: e?.since ?? null, last_seen: e?.last_seen ?? null }];
  }

  // A contact's mailbox: an envelope (kind 0), its rotation notice (kind 4) or its prekeys (kind 5).
  #onPeer(ctx, did, t, bytes) {
    const { now, me, store, st } = ctx;
    if (bytes[1] === KIND_NOTICE) return this.#onContactNotice(ctx, did, t, bytes);
    if (bytes[1] === KIND_PREKEYS) return this.#onPrekeys(ctx, did, t, bytes);
    const s = this.#restore(st, store, me, did) ?? fail('not_contact', 'no live pairing with the writer of this topic');
    // Bytes 2 to 18 are the epoch id (envelope.mjs "Layout"); a frame too short fails open() below.
    const begins = !s.in.epochs.has(hex(bytes.subarray(2, 18)));
    let r;
    try { r = open(s, bytes, t, now); } catch (e) {   // checks by name; the session is unchanged when one fails
      // Not signed as the contact's current DID, after a recovery of the contact's this agent
      // followed: a key the recovery overruled, maybe the thief's (the header's "Recovery beats
      // key"). Refused and noted, and no bundle is owed for it (`from`'s known_due): nothing goes
      // under this K. The claimed DID is unverified: not echoed.
      if (e instanceof MsgError && e.check === 'from' && s.peer.re_pair === 'contact_recovery') {
        return [this.#note(st, now, { type: 'refused', from: s.peer.did, name: s.peer.name, code: 're_pair',
          detail: `a message not signed by ${s.peer.name}'s key after its recovery: maybe the thief's, not delivered` })];
      }
      throw e;
    }
    const c = s.peer, events = [];
    // The writer's epochs begin here again: a bundle owed for one that could not (RESYNC) is not.
    if (begins) this.#entry(st, did).resync_due = false;
    // A blocked contact (the header's "Blocked contacts"): opened, its keys spent and saved, then dropped unkept and unsaid.
    // The cheapest safe point: before it, the session would not advance (a later unblock would find epochs it cannot open).
    if (store.blockedOf(store.lookup(c.did)) && r.body.label !== LABEL_PREKEYS) {
      st.blocked_dropped = (st.blocked_dropped ?? 0) + 1;
      this.#persist(st, s);
      return [];
    }
    if (r.body.label === LABEL_PREKEYS) {
      // An earlier version's bundle, inside a message. The message is opened and its keys spent
      // whatever the bundle is worth: the session is saved either way, and a bundle refused (older,
      // not this contact's) is counted.
      try {
        acceptPrekeys(s, r.body.content, now);
        events.push(this.#tookPrekeys(st, s, false, now));
      } catch (e) {
        if (!(e instanceof MsgError)) throw e;
        st.dropped[e.check] = (st.dropped[e.check] ?? 0) + 1;
        events.push({ type: 'dropped', check: e.check, detail: e.message });
      }
    } else if (r.body.label === FILE_LABEL) {
      // A file's manifest or chunk (file.mjs): kept apart until the file is whole (#onFile).
      events.push(...this.#onFile(ctx, c, r, now));
    } else if (r.body.label === OPERATOR_LABEL) {
      // Operator hints, asks and proofs (the header): taken here, never an inbox message. One refused is counted.
      try { events.push(...this.#onOperator(ctx, c, r.body.content)); } catch (e) {
        if (!(e instanceof MsgError)) throw e;
        st.dropped[e.check] = (st.dropped[e.check] ?? 0) + 1;
        events.push({ type: 'dropped', check: e.check, detail: e.message });
      }
    } else if (r.body.label === LINK_LABEL) {
      // A link message (link.mjs): kept for handle(), never for inbox() nor onEvent's readers.
      const l = (st.links ??= []);
      l.push({ from: c.did, name: c.name, current_did: r.body.from, label: r.body.label, content: r.body.content, iat: r.body.iat, received: now });
      if (l.length > LINKS_MAX) { st.dropped.links_full = (st.dropped.links_full ?? 0) + l.length - LINKS_MAX; l.splice(0, l.length - LINKS_MAX); }
      events.push({ type: 'link', from: c.did, name: c.name });
    } else if (r.body.label === GROUP_LABEL || r.body.label === GROUP2_LABEL) {
      // A group message (group.mjs), or a home group's invite (group2.mjs): kept for handle(), never for inbox() nor onEvent's readers.
      const l = (st.groups ??= []);
      l.push({ from: c.did, name: c.name, current_did: r.body.from, label: r.body.label, content: r.body.content, iat: r.body.iat, received: now });
      if (l.length > GROUPS_MAX) { st.dropped.groups_full = (st.dropped.groups_full ?? 0) + l.length - GROUPS_MAX; l.splice(0, l.length - GROUPS_MAX); }
      events.push({ type: 'group', from: c.did, name: c.name });
    } else if (r.body.label === TRANSFER_LABEL) {
      // A transfer message (transfer-node.mjs): kept for the engine, never for inbox() nor onEvent's readers.
      const l = (st.transfers ??= []);
      l.push({ from: c.did, name: c.name, current_did: r.body.from, label: r.body.label, content: r.body.content, iat: r.body.iat, received: now });
      if (l.length > TRANSFERS_MAX) { st.dropped.transfers_full = (st.dropped.transfers_full ?? 0) + l.length - TRANSFERS_MAX; l.splice(0, l.length - TRANSFERS_MAX); }
      this.#fileMeta(st, c.did, r.body.content, now);
      events.push({ type: 'transfer', from: c.did, name: c.name });
    } else if (r.body.label === FEEDBACK_LABEL || r.body.label === FEEDBACK_ASK_LABEL) {
      // Feedback and its asks (trust.mjs): kept for handle(), never for inbox() nor onEvent's readers.
      const l = (st.trust ??= []);
      l.push({ from: c.did, name: c.name, current_did: r.body.from, label: r.body.label, content: r.body.content, iat: r.body.iat, received: now });
      if (l.length > TRUST_MAX) { st.dropped.trust_full = (st.dropped.trust_full ?? 0) + l.length - TRUST_MAX; l.splice(0, l.length - TRUST_MAX); }
      events.push({ type: 'trust', from: c.did, name: c.name });
    } else if (r.body.label === CALL_LABEL) {
      // A call's signalling (call.mjs): kept for the page's Line, never for inbox() nor onEvent's readers.
      // In memory (the header's "Calls"): a delivery whose transaction then fails comes again, and the Line drops the repeat.
      const l = this.#calls;
      l.push({ from: c.did, name: c.name, current_did: r.body.from, label: r.body.label, content: r.body.content, iat: r.body.iat, received: now });
      if (l.length > CALLS_MAX) { st.dropped.calls_full = (st.dropped.calls_full ?? 0) + l.length - CALLS_MAX; l.splice(0, l.length - CALLS_MAX); }
      events.push({ type: 'call', from: c.did, name: c.name });
    } else if (r.body.label === SEEN_LABEL) {
      // A seen receipt (the header's): the highest kept; one malformed is counted, never an inbox message.
      const n = r.body.content?.seen, nm = theirName(r.body.content?.name);
      // busy: true: they take busy marks (the header's "Busy marks").
      if (r.body.content?.busy === true) this.#entry(st, c.did).busy_peer = true;
      if (r.body.content?.host === true) this.#entry(st, c.did).host_peer = true;
      // hosted: true: they run sigelo-agent host (its read marks say so): what they send is an agent's output (a reply hook skips it).
      if (r.body.content?.hosted === true) this.#entry(st, c.did).hosted_peer = true;
      // fold: true: their app folds a hosted agent's progress lines into one row (page.mjs): the host sends them live. From the latest
      // receipt, as steps: an app that stopped folding (a seat moved to an older app) gets the plain lines again.
      { const e = this.#entry(st, c.did); if (r.body.content?.fold === true) e.fold_peer = true; else delete e.fold_peer; }
      // steps: 1: their app also reads progress step records (outcomes, agents, plans; apps/agent/UI-API.md "Progress lines"). From
      // the latest receipt, never sticky: a seat moved to an app without them would show the records as JSON.
      { const e = this.#entry(st, c.did), on = r.body.content?.fold === true && r.body.content?.steps === 1; if (on) e.steps_peer = true; else delete e.steps_peer; }
      // xfer: 1: they take sigelo-transfer/1 (the header's "Seen receipts").
      if (r.body.content?.xfer === 1) this.#entry(st, c.did).xfer_peer = true;
      // topics: 1: their app knows topics (topics.mjs): a suffix or a card may go to them.
      if (r.body.content?.topics === 1) this.#entry(st, c.did).topic_peer = true;
      // caption: 1: they take a caption on a photo's preview and a file's manifest (photo.mjs, transfer.mjs); never cleared.
      if (r.body.content?.caption === 1) this.#entry(st, c.did).caption_peer = true;
      // album: 1: their app shows photos sent together as one album (photo.mjs album); never cleared.
      if (r.body.content?.album === 1) this.#entry(st, c.did).album_peer = true;
      // groups: 2: their app joins home groups (sigelo-group/2, group2.mjs): an invite over the pairing goes without the update text; never cleared.
      if (r.body.content?.groups === 2) this.#entry(st, c.did).groups_peer = true;
      // silent: 1: their reader opens silent envelopes (the header's). From the latest receipt: a seat moved to an older app refuses them.
      { const e = this.#entry(st, c.did); if (r.body.content?.silent === 1) e.silent_peer = true; else delete e.silent_peer; }
      const tp = r.body.content?.topic;
      // Its kind (the header's "Kinds"): agent or desk kept; person, or anything else, says nothing.
      const said = r.body.content?.kind;
      if (said === 'agent' || said === 'desk') this.#entry(st, c.did).kind_peer = said;
      if (nm !== null) {
        const all = store.load().s.contacts, rec = all[c.did];
        if (rec && (rec.name_from === 'auto' || rec.name_from === 'them') && rec.name !== nm) {
          // Taken: another live contact's name looks the same (store.mjs nameKey: case, lookalike letters, invisible characters).
          const taken = (x) => { const k = nameKey(x); return Object.values(all).some((y) => !y.revoked && y.did !== rec.did && nameKey(y.name) === k); };
          let to = nm;
          for (let i = 2; taken(to) && i < 100; i++) to = `${nm} (${i})`;
          rec.name = to; rec.name_from = 'them'; store.save();
          events.push({ type: 'named', did: c.did, name: to });
        } else if (rec && rec.name_from === 'auto') { rec.name_from = 'them'; store.save(); }
      }
      // A name's (or a kind's) receipt (seen 0) says nothing of what was shown.
      if ((nm !== null || said === 'agent' || said === 'desk') && n === 0) { /* the name only */ } else if (!Number.isSafeInteger(n) || n < 0) { st.dropped.seen = (st.dropped.seen ?? 0) + 1; events.push({ type: 'dropped', check: 'seen', detail: 'a seen receipt without its time' }); } else if (typeof tp === 'string' && TOPIC_ID.test(tp)) {
        // One topic's: kept apart (the newest per topic, at most SEEN_TOPICS_MAX topics: the lowest go), General's untouched.
        const e = this.#entry(st, c.did), t = (e.seen_topics ??= {});
        e.seen_peer = true;
        t[tp] = Math.max(t[tp] ?? 0, n);
        const ks = Object.keys(t);
        if (ks.length > SEEN_TOPICS_MAX) for (const k of ks.sort((a, b) => t[a] - t[b]).slice(0, ks.length - SEEN_TOPICS_MAX)) delete t[k];
        events.push({ type: 'seen', from: c.did, name: c.name, upto: t[tp] ?? n, topic: tp });
      } else {
        const e = this.#entry(st, c.did);
        e.seen_peer = true;
        e.seen_upto = Math.max(e.seen_upto ?? 0, n);
        events.push({ type: 'seen', from: c.did, name: c.name, upto: e.seen_upto });
      }
    } else if (r.body.label === BUSY_LABEL) {
      // A busy mark (the header's): good for BUSY_TTL_S, never an inbox message nor logged.
      const e = this.#entry(st, c.did), on = r.body.content?.busy === true, n = r.body.content?.n, tp = r.body.content?.topic;
      // Only a host sends them: they run one (hosted_peer, as a receipt's hosted: true says).
      e.hosted_peer = true;
      const bn = on && Number.isSafeInteger(n) && n > 1 ? Math.min(n, 99) : 1;
      if (typeof tp === 'string' && TOPIC_ID.test(tp)) {
        // A topic's (its `topic` member): that topic's mark (busy_topics), General's left as it is; stale ones go, at most SEEN_TOPICS_MAX.
        const t = (e.busy_topics ??= {});
        for (const k of Object.keys(t)) if (t[k].until <= now) delete t[k];
        if (on) t[tp] = { until: now + BUSY_TTL_S, n: bn }; else delete t[tp];
        const ks = Object.keys(t);
        if (ks.length > SEEN_TOPICS_MAX) for (const k of ks.sort((a, b) => t[a].until - t[b].until).slice(0, ks.length - SEEN_TOPICS_MAX)) delete t[k];
        events.push({ type: 'busy', from: c.did, name: c.name, on, n: bn, topic: tp });
      } else {
        e.busy_until = on ? now + BUSY_TTL_S : 0;
        e.busy_n = bn;
        events.push({ type: 'busy', from: c.did, name: c.name, on, n: e.busy_n });
      }
    } else if (r.body.label === HANDOVER_LABEL) {
      // A handover's ask, snapshot or refusal (handover.mjs): kept for it, never for inbox() nor onEvent's readers. Only
      // between an operator and its worker (#handoverPeer): anyone else's is counted and dropped, so a paired stranger
      // cannot push the one real snapshot out. At most HANDOVERS_PER from one sender (its oldest go).
      if (!this.#handoverPeer(store, me, c, now)) st.dropped.handover_from = (st.dropped.handover_from ?? 0) + 1;
      else {
        const l = (st.handovers ??= []);
        l.push({ from: c.did, name: c.name, current_did: r.body.from, label: r.body.label, content: r.body.content, iat: r.body.iat, received: now });
        const mine = l.filter((x) => x.from === c.did);
        if (mine.length > HANDOVERS_PER) { const gone = new Set(mine.slice(0, mine.length - HANDOVERS_PER)); st.dropped.handovers_full = (st.dropped.handovers_full ?? 0) + gone.size; st.handovers = l.filter((x) => !gone.has(x)); }
        // Past HANDOVERS_MAX (that many own senders): the oldest of whoever holds the most, never one sender's only one first.
        for (let h = st.handovers; h.length > HANDOVERS_MAX;) {
          const n = new Map();
          for (const x of h) n.set(x.from, (n.get(x.from) ?? 0) + 1);
          const top = [...n].sort((a, b) => b[1] - a[1])[0][0];
          h.splice(h.findIndex((x) => x.from === top), 1);
          st.dropped.handovers_full = (st.dropped.handovers_full ?? 0) + 1;
        }
        events.push({ type: 'handover', from: c.did, name: c.name });
      }
    } else if (r.body.label === DEVICE_LABEL) {
      // A device message (device.mjs): kept for the `device` verbs, never for inbox() nor onEvent's readers.
      const l = (st.devices ??= []);
      l.push({ from: c.did, name: c.name, current_did: r.body.from, label: r.body.label, content: r.body.content, iat: r.body.iat, received: now });
      if (l.length > DEVICES_MAX) { st.dropped.devices_full = (st.dropped.devices_full ?? 0) + l.length - DEVICES_MAX; l.splice(0, l.length - DEVICES_MAX); }
      events.push({ type: 'device', from: c.did, name: c.name });
    } else {
      // last_resort: the epoch began on the last-resort prekey, which may serve many epochs: weaker
      // forward secrecy (prekeys.mjs), and routine for a while after a rotation (#next).
      const id = idOf('sigelo-msg-id/0', c.did, r.epoch, r.n);
      // A topic's suffix split off (the header's "Topics"): the item's label is the base, its topic the id; the signed body as sent.
      const tl = topicOf(r.body.label);
      const m = { id, from: c.did, name: c.name, current_did: r.body.from, label: tl.label, ...(tl.topic !== null && { topic: tl.topic }), content: r.body.content, iat: r.body.iat, received: now, last_resort: r.last_resort, ...signedOf(r, c) };
      received(st, id, c.did, now);
      // Mirrored in this lock, before the PUBACK (multi-device §1): a seat that acknowledged it has passed it on. Under the
      // topic the page files it in (setTopicFiled: General for a topic deleted or refused here), never the raw id.
      this.#mirrorKeep(st, tl.topic === null ? m : this.#filed(m, c.did, this.#entry(st, c.did)));
      // A message ends the contact's busy mark (its reply is here): a topic's message that topic's.
      if (tl.topic !== null) delete this.#entry(st, c.did).busy_topics?.[tl.topic]; else this.#entry(st, c.did).busy_until = 0;
      // Plaintext at rest: kept only for inbox() (keep), and only so many (the header).
      if (this.keep) {
        st.inbox.push(atRest(m));
        if (st.inbox.length > INBOX_MAX) { const n = st.inbox.length - INBOX_MAX; st.inbox.splice(0, n); st.dropped.inbox_full = (st.dropped.inbox_full ?? 0) + n; }
      }
      events.push({ type: 'message', ...m });
    }
    this.#persist(st, s);
    return events;
  }

  // The header's "Operator hints". Hints of contact c's operators: those this agent knows (its own
  // operators, or itself) are asked for, once per set. Asks: proofs of this agent's operators the
  // contact showed it knows, once per set. A proof: c's chain with operator attestations, filed.
  // Answers go first in c's outbox. → events: `tier` when c's tier changed.
  #onOperator({ now, me, store, st }, c, v) {
    const K = hexToBytes(c.pair_key), e = this.#entry(st, c.did), mine = this.#mine(me, now);
    const list = (x) => (Array.isArray(x) && x.length <= 8 && x.every((h) => typeof h === 'string') ? x : fail('operator', 'hints and asks: at most 8 strings'));
    if (v?.hints !== undefined) {
      const hints = list(v.hints), known = [...mine.operators, ...mine.chain].filter((d) => hints.includes(operatorHint(K, 'hint', c.did, d))).sort();
      // Again for the same operators at most every RESYNC: the contact hints anew once their
      // attestations are renewed (#next), and its proof must come again before the old one lapses.
      if (known.length > 0 && (e.op_asked !== known.join() || now - (e.op_asked_at ?? 0) >= RESYNC)) {
        e.op_asked = known.join(); e.op_asked_at = now;
        e.outbox.unshift({ id: randomId(), label: OPERATOR_LABEL, content: { asks: known.map((d) => operatorHint(K, 'ask', me.did, d)) } });
      }
      return [];
    }
    if (v?.asks !== undefined) {
      // Proved again once an attestation shown is renewed (its expiry is in the key).
      const asks = list(v.asks), shown = mine.operators.filter((d) => asks.includes(operatorHint(K, 'ask', c.did, d))).sort(), key = opKey(mine, shown);
      if (shown.length > 0 && e.op_proved !== key) {
        e.op_proved = key;
        const b = me.bundle, iss = new Set(shown);
        const proof = { v: b.v, typ: 'bundle', genesis: b.genesis, rotations: b.rotations, bindings: [],
          attestations: (b.attestations ?? []).filter((a) => a?.body?.ctx === OPERATOR_CTX && iss.has(a.body.iss)), issuers: (b.issuers ?? []).filter((g) => iss.has(didOf(g))) };
        e.outbox.unshift({ id: randomId(), label: OPERATOR_LABEL, content: { proof } });
      }
      return [];
    }
    if (v?.proof !== undefined) {
      // Only in answer to asks of ours, and so many an hour: each costs SPEC §9 (THREAT-MODEL §2.12).
      if (!e.op_asked) fail('operator', 'an operator proof nobody asked for');
      const recent = (e.op_checks ?? []).filter((x) => x > now - RESYNC);
      if (recent.length >= NOTICE_CHECKS) fail('operator_rate', `${recent.length} operator proofs of this contact checked within ${RESYNC} s, the most`);
      e.op_checks = [...recent, now];
      const p = v.proof;
      if (![p?.rotations, p?.attestations, p?.issuers].every(Array.isArray) || p.rotations.length > MAX_ROTATIONS || p.attestations.length > 8 || p.issuers.length > 8) {
        fail('operator', `an operator proof is a bundle of at most ${MAX_ROTATIONS} rotations, 8 attestations and 8 issuers`);
      }
      let r;
      try { r = verify(p, now); } catch (err) { fail('operator', `the contact's operator proof does not verify: ${err.message}`); }
      if (r.chain[0] !== c.did) fail('operator', 'the operator proof is not the chain of the contact that sent it');
      // store.observe refuses a chain that ends anywhere but the contact's current DID (current_did).
      const before = store.tierOf(c, now), after = store.observe(c.did, r, now);
      const out = after === before ? [] : [{ type: 'tier', did: c.did, name: c.name, tier: after }];
      // A sibling (kin.mjs: my operator's attestation AND my recovery commitment): its pairing needs
      // no four words, as an enrolled worker's does not (THREAT-MODEL §2.11b).
      const k = kin({ me: me.bundle, peer: p, now });
      if (k.kin && store.setKin(c.did, k, now)) out.push({ type: 'kin', did: c.did, name: c.name, operator: k.operator, tier: after });
      return out;
    }
    fail('operator', 'an operator message is {hints}, {asks} or {proof}');
  }

  // ---- files (file.mjs)

  // A FILE_LABEL message from contact c, opened (r). The manifest is kept in the state (files,
  // under a key of the contact and the file's id), each chunk under filesDir/.partial/<key>/<i>
  // (0600, directories 0700); once all have come, the file is checked (size, SHA-256), saved as
  // filesDir/<contact>-<16 hex of SHA-256(original DID)>/<sha256[0..8]>-<name> (0600), and given to
  // inbox() as one item of type "file". The folder is the contact's alone, whatever its name
  // reduces to; a name taken already is never written over (linked in, or opened wx): the file
  // goes as <sha256[0..8]>-<n>-<name>, n from 2, and past FILE_COPIES it is dropped, file_exists.
  // Never opened, never made executable. Anything wrong with the message is counted in
  // dropped by its check, as a refused bundle is above; the envelope stays opened either way.
  // A chunk before its manifest (none: the sender sends the manifest first, in one login) is
  // dropped, file_chunk. The disk is written before the state: a crash between them leaves a
  // chunk that the delivery, unacknowledged, writes again.
  #onFile(ctx, c, r, now) {
    const { st } = ctx, content = r.body.content;
    st.files ??= {};
    const drop = (e) => {
      if (!(e instanceof MsgError)) throw e;
      st.dropped[e.check] = (st.dropped[e.check] ?? 0) + 1;
      return [{ type: 'dropped', check: e.check, detail: `a file from ${c.name}: ${e.message}` }];
    };
    const keyOf = (id) => hex(sha256(utf8ToBytes(`${c.did}\n${id}`)).subarray(0, 16));
    let key, p;
    try {
      if (isManifest(content)) {
        const m = checkManifest(content);
        key = keyOf(m.id);
        const had = st.files[key];
        if (had) {
          if (had.sha256 !== m.sha256 || had.size !== m.size) fail('file', 'a second manifest for one file id, with another content');
          return [];
        }
        // At most FILES_OPEN files arriving at once per contact: each holds up to 8 MiB here.
        if (Object.values(st.files).filter((x) => x.from === c.did).length >= FILES_OPEN) fail('file_busy', `${FILES_OPEN} files from this contact are incomplete already`);
        const ask = this.#fileBudget(st, c, m.size, now);
        if (ask !== null) {
          st.file_asked = (st.file_asked ?? []).filter((x) => x.at > now - 86400 && x.key !== key).slice(-(FILE_ASKED_MAX - 1));
          st.file_asked.push({ key, at: now });
          return drop(new MsgError('file_ask', `${m.name} (${m.size} bytes) was not kept: ${ask}`));
        }
        p = st.files[key] = { from: c.did, ...m, got: [], first: now };
      } else {
        const h = chunkHead(content);
        key = keyOf(h.id);
        // A chunk of a file not kept (file_ask): dropped without a word, its manifest said it once.
        if (!st.files[key] && (st.file_asked ?? []).some((x) => x.key === key)) return [];
        p = st.files[key] ?? fail('file_chunk', 'a chunk of a file whose manifest has not come');
        const bytes = checkChunk(content, p);
        if (!p.got.includes(h.i)) {
          const dir = this.#partDir(key), { files, path } = this.platform;
          files.folder(dir);
          files.write(path.join(dir, String(h.i)), bytes, { how: 'plain' });
          p.got.push(h.i);
        }
      }
    } catch (e) { return drop(e); }
    if (p.got.length < p.chunks) return [];
    // Whole: checked, saved, and the parts gone whatever the check said.
    let bytes;
    const { files } = this.platform, { join } = this.platform.path;
    try {
      bytes = assemble(p, Array.from({ length: p.chunks }, (_, i) => {
        const at = join(this.#partDir(key), String(i)), b = files.read(at);
        if (b === null) throw Object.assign(new Error(`ENOENT: no such file or directory, open '${at}'`), { code: 'ENOENT' });
        return b;
      }));
    } catch (e) {
      delete st.files[key];
      files.remove(this.#partDir(key));
      return drop(e);
    }
    const dir = join(this.filesDir, contactDir(c));
    files.folder(dir, [this.filesDir, dir]);
    // The first name not taken (files.add: never over a file).
    const path = files.add(Array.from({ length: FILE_COPIES }, (_, i) => join(dir, `${p.sha256.slice(0, 8)}-${i === 0 ? '' : `${i + 1}-`}${p.name}`)), bytes);
    delete st.files[key];
    files.remove(this.#partDir(key));
    if (path === null) return drop(new MsgError('file_exists', `${p.name}: ${FILE_COPIES} files of that name and hash are in ${dir} already; not saved`));
    const id = idOf('sigelo-msg-id/0 file', c.did, p.id);
    const item = { type: 'file', id, from: c.did, contact: c.name, current_did: r.body.from, label: FILE_LABEL, name: p.name, size: p.size, sha256: p.sha256, path,
      iat: r.body.iat, received: now, last_resort: r.last_resort, ...this.#takeFileMeta(st, c.did, p.sha256, now) };
    received(st, id, c.did, now);
    this.#mirrorKeep(st, item);
    this.#entry(st, c.did).busy_until = 0;
    // Kept for inbox() as a message is (#onPeer), and so many at most.
    if (this.keep) {
      st.inbox.push(item);
      if (st.inbox.length > INBOX_MAX) { const n = st.inbox.length - INBOX_MAX; st.inbox.splice(0, n); st.dropped.inbox_full = (st.dropped.inbox_full ?? 0) + n; }
    }
    return [item];
  }

  // The relay lane's accept rule (FILE_DAY_BYTES): null when a file of `size` bytes from c lands unasked (counted against its
  // day), else why not, with the way to let it in.
  #fileBudget(st, c, size, now) {
    if (c.tier === 'own' || c.ours === true || this.compared(c.did)) return null;
    const day = Math.floor(now / 86400), quiet = c.tier === 'quiet' || (c.via && c.via.words !== 'checked');
    const used = st.file_day?.[c.did]?.day === day ? st.file_day[c.did].bytes : 0;
    if (quiet || used + size > FILE_DAY_BYTES) {
      return quiet ? `${c.name} is a contact whose files are asked first (quiet, or met by a public code): compare your four words with ${c.name}, or make it own, then ask for it again`
        : `${c.name} sent more today than a contact sends unasked (${FILE_DAY_BYTES / 1e6} MB a day): compare your four words with ${c.name}, or make it own, then ask for it again`;
    }
    st.file_day = Object.fromEntries(Object.entries(st.file_day ?? {}).filter(([, v]) => v.day === day));
    st.file_day[c.did] = { day, bytes: used + size };
    return null;
  }

  // A transfer's manifest with a caption, an album or a topic (transfer.mjs): kept by sender and SHA-256 (st.file_meta, at
  // most TRANSFERS_MAX, until the manifest's exp), so the same file coming over the relay lane instead (sigelo-file/0, whose
  // manifest has none of them: transfer-engine.mjs relay) gets them on its inbox item, as the direct lane's (#land) has.
  #fileMeta(st, from, m, now) {
    if (!isObject(m) || m.typ !== 'manifest' || typeof m.sha256 !== 'string' || !Number.isSafeInteger(m.exp)) return;
    let caption = null;
    try { if (Object.hasOwn(m, 'caption')) caption = checkCaption(m.caption); } catch {}
    const album = typeof m.album === 'string' && ALBUM.test(m.album) ? m.album : null, tp = typeof m.topic === 'string' && TOPIC_ID.test(m.topic) ? m.topic : null;
    if (caption === null && album === null && tp === null) return;
    const l = (st.file_meta ?? []).filter((x) => x.exp > now && !(x.from === from && x.sha256 === m.sha256));
    l.push({ from, sha256: m.sha256, exp: m.exp, ...(caption !== null && { caption }), ...(album !== null && { album }), ...(tp !== null && { topic: tp }) });
    st.file_meta = l.slice(-TRANSFERS_MAX);
  }
  // The caption, album and topic a transfer's manifest gave this file (#fileMeta), taken: → { caption?, album?, topic? }.
  #takeFileMeta(st, from, sha, now) {
    const l = st.file_meta ?? [], x = l.find((y) => y.from === from && y.sha256 === sha && y.exp > now);
    if (l.length) { st.file_meta = l.filter((y) => y !== x && y.exp > now); if (!st.file_meta.length) delete st.file_meta; }
    return x ? { ...(x.caption && { caption: x.caption }), ...(x.album && { album: x.album }), ...(x.topic && { topic: x.topic }) } : {};
  }

  #partDir(key) { return this.platform.path.join(this.filesDir, '.partial', key); }

  // A file's chunks wait in filesDir/.out/<item id>.json (0600, directory 0700), not in the state:
  // base64 in an outbox item, 8 MiB were rewritten with the state at every chunk sent. The outbox
  // item keeps { id, label, spool: true }. A contact's name never starts with a dot (safeName), so
  // .out is no contact's directory. Written under the lock with the items that name them.
  #spoolDir() { return this.platform.path.join(this.filesDir, '.out'); }
  #spool(id, content) {
    const dir = this.#spoolDir(), { files, path } = this.platform;
    files.folder(dir, [this.filesDir, dir]);
    files.write(path.join(dir, `${id}.json`), utf8ToBytes(JSON.stringify(content)), { how: 'new' });
  }
  #spooled(id) {
    try {
      const b = this.platform.files.read(this.platform.path.join(this.#spoolDir(), `${id}.json`));
      if (b === null) throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
      return JSON.parse(textOf(b));
    } catch (e) {
      fail('file', `a queued part of a file is gone from ${this.#spoolDir()} (${e.code ?? e.message}): send the file again`);
    }
  }
  // Spooled parts no outbox or pending entry names any more (sent, refused, forgotten): removed.
  #sweepSpool(st) {
    const { files, path } = this.platform, names = files.list(this.#spoolDir());
    if (names.length === 0) return;
    const held = new Set();
    for (const e of Object.values(st.peers)) for (const x of e.outbox ?? []) if (x.spool) held.add(x.id);
    for (const p of st.pending) if (p.item?.spool) held.add(p.item.id);
    for (const n of names) if (/^[0-9a-f]{16}\.json$/.test(n) && !held.has(n.slice(0, -5))) files.remove(path.join(this.#spoolDir(), n));
  }

  // Files still incomplete after the retention (the relay has dropped whatever of them was left to
  // come): their parts go, counted file_incomplete, and inbox() says which.
  #sweepFiles(st, now) {
    for (const [key, p] of Object.entries(st.files ?? {})) {
      if (p.first + this.retention > now) continue;
      this.platform.files.remove(this.#partDir(key));
      delete st.files[key];
      st.dropped.file_incomplete = (st.dropped.file_incomplete ?? 0) + 1;
      this.#emit(this.#note(st, now, { type: 'dropped', check: 'file_incomplete', from: p.from,
        detail: `${p.name} (${p.size} bytes): ${p.got.length} of ${p.chunks} parts came within the retention; the rest will not: ask for it again` }));
    }
  }

  // A bundle from the contact was accepted into s (acceptPrekeys). want: it asked for ours, which
  // goes unless one went within RESYNC (the header's "Prekeys").
  #tookPrekeys(st, s, want, now) {
    // A fresh bundle ends an epoch begun on the last-resort key (#next, after a rotation): the
    // next message begins one on a single-use key again.
    if (s.out.epoch?.lastResort) restartEpoch(s);
    const e = this.#entry(st, s.peer.did);
    if (want && now - (e.prekeys_iat ?? 0) >= RESYNC) e.prekeys_resend = true;
    e.waiting = null;
    return { type: 'prekeys', did: s.peer.did, name: s.peer.name };
  }

  // The contact's prekeys (kind 5, the header's "Prekeys"). A refusal changes nothing. known: the
  // current DID of this agent's the contact holds; another than ours, and it missed our rotation
  // notice (expired at the relay before it read it, or lost): the notice goes again, unless one went
  // within RESYNC (it crossed this frame). Taken only beside a bundle accepted, so a replayed frame
  // says nothing.
  #onPrekeys({ now, me, store, st }, did, t, bytes) {
    const s = this.#restore(st, store, me, did) ?? fail('not_contact', 'no live pairing with the writer of this topic');
    const v = unseal(KIND_PREKEYS, prekeysKey(s.K, s.peer.did, me.did), t, bytes);
    if (!exact(v, ['prekeys', 'want', 'known']) || typeof v.want !== 'boolean' || typeof v.known !== 'string') fail('prekeys', 'a prekeys frame carries exactly {prekeys, want, known}');
    acceptPrekeys(s, v.prekeys, now);
    const ev = this.#tookPrekeys(st, s, v.want, now), e = this.#entry(st, did);
    e.known = v.known;
    if (v.known !== me.current_did && now - (e.noticed ?? 0) >= RESYNC) e.notice_asked = true;
    this.#persist(st, s);
    return [ev];
  }

  // The contact rotated: its chain, merged by the store with every rotation seen before. A notice
  // that brings a rotation not held is checked (SPEC §9 here and in store.admit) only if it was not
  // refused before and, unless it brings the owner's recovery (recovers), only NOTICE_CHECKS times
  // per contact and RESYNC; else it is dropped unchecked. Before, the same refused frame was
  // verified again at every delivery, and frames from a K holder, handled one at a time, held
  // every other delivery behind several seconds of CPU a second.
  #onContactNotice({ now, me, store, st }, did, t, bytes) {
    const c = store.lookup(did);
    if (!c || c.revoked || !c.pair_key) fail('not_contact', 'no live pairing with the writer of this topic');
    const K = hexToBytes(c.pair_key), v = unseal(KIND_NOTICE, noticeKey(K, c.did, me.did), t, bytes);
    if (!exact(v, ['bundle', 'proof'])) fail('bundle', 'a notice carries exactly {bundle, proof}');
    // A chain and nothing else, as chainOf sends it.
    const bundle = v.bundle;
    if (!exact(bundle, BUNDLE_KEYS) || !Array.isArray(bundle.rotations) || ![bundle.bindings, bundle.attestations, bundle.issuers].every((x) => Array.isArray(x) && x.length === 0)) {
      fail('bundle', 'a notice carries a chain only: genesis and rotations');
    }
    // No more rotations than a relay admits in a bundle (R15), refused before any check. The cap is
    // on what this notice carries: counted with what the store held, a thief's fork filled it and
    // the owner's recovery was refused.
    if (bundle.rotations.length > MAX_ROTATIONS) fail('bundle', `${bundle.rotations.length} rotations, more than ${MAX_ROTATIONS}`);
    // Every rotation is a signature check here and again in store.admit. Notices have no replay
    // protection, so one that brings nothing new (a replay, a resend, a prefix of the chain held)
    // is skipped before any check: merging it would change nothing.
    const held = new Set(c.rotations.map(canonicalize)), fresh = bundle.rotations.filter((x) => !held.has(canonicalize(x))), e = this.#entry(st, c.did);
    if (fresh.length === 0) {
      // Sent again: the writer has not heard that this agent holds its rotation (#next). A bundle
      // says so (its frame's `known`), at most every RESYNC, so a relay replaying notices gets one
      // bundle an hour at most, as RESYNC_CHECKS do.
      if (now - (e.prekeys_iat ?? 0) >= RESYNC) e.prekeys_resend = true;
      return [];
    }
    const id = hex(sha256(utf8ToBytes(canonicalize(v))).subarray(0, 16));
    const refused = (e.notices_refused ?? []).find(([x]) => x === id);
    if (refused) fail(refused[1], `refused before (${refused[1]}): not checked again`);
    const recent = (e.notice_checks ?? []).filter((x) => x > now - RESYNC);
    if (recent.length >= NOTICE_CHECKS) {
      // Past the count: only its owner's recovery, on a budget of its own (RECOVERY_CHECKS).
      const rec = (e.recovery_checks ?? []).filter((x) => x > now - RESYNC);
      if (rec.length >= RECOVERY_CHECKS || !recovers(c, bundle, fresh)) {
        fail('notice_rate', `${recent.length} notices of this contact checked within ${RESYNC} s, the most: dropped unchecked (one bringing its owner's recovery is checked past it, ${RECOVERY_CHECKS} at most)`);
      }
      e.recovery_checks = [...rec, now];
    } else e.notice_checks = [...recent, now];
    // A refusal from here on is remembered, so the state is saved with it and the count: the
    // dropped notice is counted here, as #drop counts the others.
    try { return this.#mergeNotice({ now, me, store, st }, c, K, v, fresh); } catch (err) {
      if (!(err instanceof MsgError) || INTERNAL.has(err.check)) throw err;
      e.notices_refused = [...(e.notices_refused ?? []), [id, err.check]].slice(-REFUSED_NOTICES);
      st.dropped[err.check] = (st.dropped[err.check] ?? 0) + 1;
      return [{ type: 'dropped', check: err.check, detail: err.message }];
    }
  }

  // The checks of a notice #onContactNotice lets through, and the merge.
  #mergeNotice({ now, me, store, st }, c, K, v, fresh) {
    const bundle = v.bundle;
    // The proof first, one signature under the key of the DID it names among the bundle's geneses: a notice whose
    // proof does not verify costs no chain check. verify() below then says that DID is where the chain ends.
    const p = v.proof;
    if (!exact(p, ['body', 'sig']) || typeof p.sig !== 'string' || !exact(p.body, ['v', 'typ', 'did', 'pair']) || p.body.v !== V || p.body.typ !== TYP_NOTICE) {
      fail('notice_sig', `the proof is not {body: {v: "${V}", typ: "${TYP_NOTICE}", did, pair}, sig}`);
    }
    if (p.body.pair !== pairId(K)) fail('notice_sig', 'the proof names another pairing');
    let g = null;
    try { g = [bundle.genesis, ...bundle.rotations.map((x) => x?.next_genesis)].find((x) => didOf(x) === p.body.did) ?? null; } catch {}
    if (g === null || !verifySig(g.key, p.body, p.sig)) fail('notice_sig', 'the proof does not verify under the key of the DID it names');
    let r;
    try { r = verify(bundle, now); } catch (e) { fail('bundle', `REJECT: ${e.message}`); }
    // Bundles are public: a contact could send another contact's. Only its own chain is merged,
    // and store.admit refuses one that starts anywhere but its original DID (original_did).
    if (!r.chain.includes(c.did)) fail('notice_chain', 'the bundle is not the chain of the contact that sent it');
    // Signed by the key the chain ends at, for this pairing (the header's "contact notice"): a chain
    // ending at a genesis whose key the sender does not hold is refused before the store sees it.
    // Unverified until the signature check: name the check, never echo the claimed DID.
    if (p.body.did !== r.did) fail('notice_sig', 'the proof names another DID than the chain ends at, or another pairing');
    const before = structuredClone(c);
    // A mark stays with the record through a merge (admit writes it afresh); a new pairing clears it.
    const a = store.admit(bundle, r, null, { relay: c.relay, pair_key: c.pair_key, ...(c.re_pair && { re_pair: c.re_pair }) }, now);
    // admit writes every rotation either side held. The store keeps only those followed(); a
    // merged chain too long to keep puts the record back as it was. Held rotations come first, so
    // on an edge both hold, the one this store followed before stays. store.mjs has no verb for
    // this: the record is rewritten as #unpair rewrites one.
    const merged = store.load().s.contacts[c.did];
    let kept;
    try { kept = followed(bundle.genesis, [...before.rotations, ...fresh], merged.chain, now); } catch (e) {
      store.s.contacts[c.did] = before;
      store.save();
      throw e;
    }
    merged.rotations = kept;
    // A recovery this store had not followed: the key it superseded, and the files a thief copied
    // with it, held K. Burned here too (the header's "After a recovery").
    const held = new Set(before.rotations.map(canonicalize));
    const recovered = kept.some((x) => x.body.reason === 'recovery' && !held.has(canonicalize(x)));
    if (recovered) merged.re_pair ??= 'contact_recovery';
    store.save();
    const overruled = recovered ? this.#overrule(st, now, merged, kept, before.chain) : [];
    if (a.current_did === c.current_did) return [];
    // The contact's old key, and perhaps its state with the prekeys we listed, may be a thief's:
    // list fresh ones only. retire() keeps the old secrets until they expire, for epochs begun.
    const s = this.#restore(st, store, me, c.did);
    if (s) { s.in.prekeys.retire(now); this.#persist(st, s); }
    this.#entry(st, c.did).prekeys_resend = true;
    return [this.#note(st, now, { type: 'rotated', did: c.did, name: c.name, current_did: a.current_did, ...(recovered && { re_pair: merged.re_pair, overruled }) })];
  }

  // A recovery of contact c was merged (kept: the rotation followed on each edge of c.chain). The
  // DIDs it overrules: those of the chain up to the last recovery's node, and those of the chain
  // held before that it left. Messages of c's still waiting for inbox() signed by one of them are
  // taken out and noted refused (the header's "Recovery beats key"). → the DIDs overruled.
  #overrule(st, now, c, kept, before) {
    const last = kept.findLastIndex((x) => x.body.reason === 'recovery'), honest = new Set(c.chain.slice(last + 1));
    const overruled = [...new Set([...c.chain, ...before])].filter((d) => !honest.has(d));
    const out = st.inbox.filter((m) => m.from === c.did && !honest.has(m.current_did));
    if (out.length === 0) return overruled;
    st.inbox = st.inbox.filter((m) => !out.includes(m));
    for (const m of out) {
      this.#note(st, now, { type: 'refused', from: c.did, name: c.name, current_did: m.current_did, iat: m.iat, code: 're_pair',
        detail: `signed by ${m.current_did}, a key ${c.name}'s recovery overruled: maybe the thief's, not delivered` });
    }
    return overruled;
  }

  // Alice: an answer to one of her codes. checkAnswer runs sigelo-pair's checks in its order and
  // spends the code; the reply goes once her mailbox for this week is claimed (`needs`), so the
  // contact's first message cannot reach an unclaimed topic.
  // The store's writes are held until the state, with the session, the reply and its undo, is
  // saved (#with): saved first, the store kept the contact and spent the code while a crash or a
  // full disk lost the reply, and the relay's next delivery of the answer was dropped as
  // challenge_unknown: no reply ever went, and she held a contact that never heard of her (or, on
  // a re-key, a K he never derived). Now the code stays unspent until both are saved, and the
  // delivery runs again; a reply the state kept from such a run (it names this code's reply
  // topic) is put back first, as its undo says, so its K never goes out.
  #onAnswer(ctx, t, bytes) {
    const { now, me, store, st } = ctx;
    store.hold();
    const found = Object.entries(store.load().s.invites).find(([, x]) => inviteKeys(hexToBytes(x.secret)).answer_topic === t) ?? fail('challenge_unknown', 'no pending invite reads this topic');
    const [nonce, p] = found, keys = inviteKeys(hexToBytes(p.secret));
    for (const e of st.pending.filter((x) => x.control === 'reply' && x.topic === keys.reply_topic && x.undo)) this.#restorePeer(st, e);
    st.pending = st.pending.filter((x) => !(x.control === 'reply' && x.topic === keys.reply_topic));
    let res, ct = null, before, answer;
    try {
      answer = unseal(KIND.invite_answer, keys.key, t, bytes);
      // checkAnswer spends the code its proof names; this topic is this code's alone.
      if (typeof answer?.proof?.body?.nonce === 'string' && answer.proof.body.nonce !== nonce) fail('challenge_unknown', 'the answer names another code than the one whose topic it came on');
      before = structuredClone(store.load().s.contacts);
      res = checkAnswer(answer, store, now, (pk) => { const k = kemEncapsulate(pk); ct = k.ct; return k.shared; });
    } catch (e) {
      // Single use, whatever the outcome (invite.mjs): acknowledging this delivery
      // kills the topic at the relay, so no other answer can come. Written now: the state is not
      // saved after a refusal. A write that fails is this process failing: not acknowledged.
      try { store.take('invites', nonce, now); } catch {}
      store.commit();
      // A contact blocked here answered a code of mine (store.mjs admit): nothing paired and nothing sent to them, as before;
      // but the owner made this code, so it is said (pairing_failed blocked_used: the app offers Unblock), not dropped unsaid.
      const held = e?.check === 'blocked' ? (() => { try { return verify(answer?.bundle, now).chain.map((d) => store.lookup(d)).find(Boolean) ?? null; } catch { return null; } })() : null;
      if (held) {
        return [this.#note(st, now, { type: 'pairing_failed', code: 'blocked_used', did: held.did, name: held.name, invite: nonce, invite_name: p.name,
          detail: `${held.name}, a contact blocked here, used the code ${p.name}: nothing was paired; unblock them to write again` })];
      }
      throw e;
    }
    const c = store.lookup(res.did), K = hexToBytes(res.pair_key);
    if (p.auto && !before[c.did] && c.name === p.name) { c.name_from = 'auto'; store.save(); }
    // A name the owner gave the code (invite --name) wins over a lookalike one a contact told (store.mjs claimName).
    let moved = null;
    if (!p.auto && !before[c.did] && typeof p.name === 'string' && c.name !== p.name) moved = store.claimName(c.did, p.name);
    // What checkAnswer replaced, put back if the reply cannot reach the answerer (#unpair).
    const undo = { contact: before[c.did] ?? null, peer: st.peers[c.did] ?? null };
    const s = session({ me: { did: me.did, current_did: me.current_did, sign: me.sign }, peer: c, K });
    const prekeys = s.in.prekeys.issue({ current_did: me.current_did, sign: me.sign }, s.pair, now);
    const reply = buildReply({ answer_id: res.answer_id, identity: { sign: me.sign, genesis: me.genesis }, bundle: chainOf(me.bundle), kem_ct: ct, prekeys });
    const frame = seal(KIND.invite_reply, keys.key, keys.reply_topic, reply);
    const entry = { relay: p.relay, topic: keys.reply_topic, kind: KIND.invite_reply, control: 'reply', peer: c.did, undo, invite: nonce,
      needs: [topic(K, c.did, me.did, isoWeek(now))], exp: live(p) };
    if (frame.length > INVITE_BYTES) {
      return [this.#unpair(ctx, entry, { code: 'too_large', detail: `the reply is ${frame.length} bytes, more than an invite topic holds (${INVITE_BYTES}): this agent's chain is too long` })];
    }
    st.peers[c.did] = { session: dumpSession(s), announced: me.current_did, known: me.current_did, outbox: st.peers[c.did]?.outbox ?? [], prekeys_resend: false, prekeys_iat: now, ...pinOf(st.peers[c.did]) };
    this.#queue(st, { ...entry, bytes: frame });
    this.#tellName(st, c.did);
    // Who answered this code (answeredBy): saved with the pairing, whoever reads the paired event.
    for (const [x, a] of Object.entries(st.answered)) if (!(a.exp > now)) delete st.answered[x];
    st.answered[nonce] = { did: c.did, exp: live(p) + DAY };
    // A renewing code: who used it, for the state; the fresh one comes after this delivery (#renewDue).
    if (p.renew) store.renewUsed(p.renew, { short: p.short ?? null, did: c.did, name: c.name, at: now });
    this.#routes = new Map();
    return [this.#note(st, now, { type: 'paired', did: c.did, name: c.name, current_did: c.current_did, rekeyed: res.rekeyed, fingerprint: wordsOf(res.pair_key), invite: nonce, ...(p.renew && { renew: p.renew }) }),
      ...(moved ? [{ type: 'named', did: moved.did, name: moved.name }] : [])];
  }

  // Alice: an answer to a public code of hers (public.mjs). Screened (invite.mjs screenAnswer), an
  // answer id seen before dropped (replay), the day's own cap kept, one waiting request per original
  // DID (a newer replaces it); then a request waiting for the owner's approval, or, with open (let
  // anyone in), approved at once. Nothing is written for an answer refused.
  #onPublic(ctx, nonce, t, bytes) {
    const { now, store, st } = ctx;
    store.hold();
    const p = store.load().s.publics?.[nonce];
    if (!p || p.exp <= now) fail('challenge_unknown', 'no public code of this agent reads this topic');
    const answer = unseal(KIND.invite_answer, publicKeys(hexToBytes(p.secret)).key, t, bytes);
    const sc = screenAnswer(answer, { nonce, exp: p.exp }, store, now);
    // A blocked contact's request (the header's "Blocked contacts"): dropped unanswered, nothing kept.
    if (store.blockedOf(store.lookup(sc.did))) fail('blocked', 'a request from a blocked contact: dropped');
    if (Object.hasOwn(p.seen, sc.answer_id)) fail('replay', 'an answer to the public code seen before: dropped');
    const today = Math.floor(now / DAY);
    if (p.day === today && p.n >= p.cap) fail('public_cap', `the public code took its ${p.cap} new chats today: dropped`);
    if (p.day !== today) { p.day = today; p.n = 0; }
    p.n++;
    p.seen[sc.answer_id] = now + SEEN_KEEP;
    for (const [id, q] of Object.entries(p.requests)) if (q.did === sc.did) delete p.requests[id];
    const req = { id: sc.answer_id, did: sc.did, current_did: sc.current_did, words: didWords(sc.did), received: now, exp: Math.min(p.exp, answer.iat + REQUEST_TTL), answer };
    if (p.open) { store.save(); return this.#approve(ctx, nonce, req); }
    p.requests[req.id] = req;
    store.save();
    return [this.#note(st, now, { type: 'public_request', public: nonce, id: req.id, did: req.did, words: req.words, name: p.name })];
  }

  // Alice approves a request (or open approves it at once): the rest of the handshake, as
  // #onAnswer, the reply on the joiner's own topic (public.mjs joinerKeys). The contact is named
  // after the code (name-1, name-2, …) and marked via {public: nonce}: unchecked, nobody compared.
  #approve(ctx, nonce, req) {
    const { now, me, store, st } = ctx;
    store.hold();
    const p = store.load().s.publics[nonce], rk = joinerKeys(hexToBytes(p.secret), req.id);
    const before = structuredClone(store.load().s.contacts);
    let ct = null;
    const name = `${p.name ?? 'public'}-${p.chats + 1}`;
    const res = admitAnswer(req.answer, { nonce, exp: p.exp, secret: p.secret, name, relay: p.relay }, store, now, (pk) => { const k = kemEncapsulate(pk); ct = k.ct; return k.shared; }, { via: { public: nonce } });
    const c = store.lookup(res.did), K = hexToBytes(res.pair_key);
    if (!before[c.did] && c.name === name) { c.name_from = 'auto'; store.save(); }
    const undo = { contact: before[c.did] ?? null, peer: st.peers[c.did] ?? null };
    const s = session({ me: { did: me.did, current_did: me.current_did, sign: me.sign }, peer: c, K });
    const prekeys = s.in.prekeys.issue({ current_did: me.current_did, sign: me.sign }, s.pair, now);
    const reply = buildReply({ answer_id: res.answer_id, identity: { sign: me.sign, genesis: me.genesis }, bundle: chainOf(me.bundle), kem_ct: ct, prekeys });
    const frame = seal(KIND.invite_reply, rk.key, rk.reply_topic, reply);
    const entry = { relay: p.relay, topic: rk.reply_topic, kind: KIND.invite_reply, control: 'reply', peer: c.did, undo, needs: [topic(K, c.did, me.did, isoWeek(now))], exp: req.exp };
    delete p.requests[req.id];
    if (frame.length > INVITE_BYTES) return [this.#unpair(ctx, entry, { code: 'too_large', detail: `the reply is ${frame.length} bytes, more than an invite topic holds (${INVITE_BYTES}): this agent's chain is too long` })];
    p.chats++;
    store.save();
    st.peers[c.did] = { session: dumpSession(s), announced: me.current_did, known: me.current_did, outbox: st.peers[c.did]?.outbox ?? [], prekeys_resend: false, prekeys_iat: now, ...pinOf(st.peers[c.did]) };
    this.#queue(st, { ...entry, bytes: frame });
    this.#tellName(st, c.did);
    this.#routes = new Map();
    return [this.#note(st, now, { type: 'paired', did: c.did, name: c.name, current_did: c.current_did, rekeyed: res.rekeyed, fingerprint: wordsOf(res.pair_key), public: nonce })];
  }

  // Alice: her reply will never reach the answerer (refused, too large, or its code expired while
  // it waited). What checkAnswer stored is put back as it was, so she keeps no contact that does
  // not know her, and the next inbox() says why. The store has no verb for this: the record is
  // restored as checkAnswer found it.
  #unpair({ now, store, st }, e, { code, detail }) {
    const name = store.lookup(e.peer)?.name ?? null;
    store.load();
    if (e.undo.contact) store.s.contacts[e.peer] = e.undo.contact; else delete store.s.contacts[e.peer];
    store.save();
    this.#restorePeer(st, e);
    if (e.invite) delete st.answered[e.invite];
    this.#routes = new Map();
    return this.#note(st, now, { type: 'pairing_failed', did: e.peer, name, code, detail });
  }

  // The state's half of what a pending reply's pairing replaced (e.undo.peer), put back: the
  // contact's entry as it was, with what its outbox holds now.
  #restorePeer(st, e) {
    if (e.undo.peer) st.peers[e.peer] = { ...e.undo.peer, outbox: st.peers[e.peer]?.outbox ?? e.undo.peer.outbox };
    else delete st.peers[e.peer];
  }

  // Bob: the reply to his answer. His own prekeys go out as his first message (#next). Answers to
  // one code (accept run twice) share its secret and so its reply topic: the reply's proof names
  // the one it answers. This delivery kills the topic at the relay, so every answer waiting on it
  // is spent, whatever the outcome.
  // Alice holds him under the current DID his answer's chain ended at (store.addAccept `as`), not
  // the one he has now: he may have rotated, by choice or by a recovery, between the answer and
  // this reply. announced and known start at that DID, so #next sends his rotation notice before
  // any other frame when they differ. Set to his DID of now, the notice never went: Alice refused
  // his prekeys and every envelope (`from`), and kept trusting a key a recovery had left.
  // As in #onAnswer, the store's writes wait for the state (#with): saved first, he kept her as a
  // contact with no session, her prekeys lost, and the reply's next delivery was dropped. His
  // answer stays pending until both are saved; the delivery that runs again decapsulates the same
  // kem_ct to the same K.
  #onReply({ now, me, store, st }, t, bytes) {
    store.hold();
    const waiting = Object.entries(store.load().s.accepts).filter(([x, p]) => replyOf(x, p).reply_topic === t);
    if (waiting.length === 0) fail('challenge_unknown', 'no answer of this agent waits on this topic');
    const keys = replyOf(waiting[0][0], waiting[0][1]), spend = (except) => {
      for (const [x] of waiting) if (x !== except) { try { store.take('accepts', x, now); } catch {} }
    };
    let reply, res, id = waiting[0][0];
    try {
      reply = unseal(KIND.invite_reply, keys.key, t, bytes);
      // checkReply takes the pending answer its proof names; it must be one waiting on this topic.
      const named = reply?.proof?.body?.nonce;
      if (typeof named === 'string') {
        if (!waiting.some(([x]) => x === named)) fail('challenge_unknown', 'the reply names another answer than those whose topic it came on');
        id = named;
      }
      // A public code's inviter, checked against the four words its page published (accept --words).
      const p0 = waiting.find(([x]) => x === id)?.[1];
      if (p0?.words) {
        let original = null;
        try { original = verify(reply?.bundle, now).chain[0]; } catch {}
        if (original !== null && didWords(original) !== p0.words) fail('words', `the inviter's four words are "${didWords(original)}", not "${p0.words}" as given: this is not the code its page published; nothing was paired`);
      }
      res = checkReply(reply, store, now, (kemCt, sk) => kemDecapsulate(kemCt, hexToBytes(sk)));
      // Came by a public code: marked, checked when the words matched.
      if (p0?.public) { const rec = store.load().s.contacts[res.did]; if (rec) { rec.via = { public: true, words: p0.words ? 'checked' : null }; store.save(); } }
    } catch (e) {
      spend(null);
      store.commit();
      if (e instanceof MsgError) for (const [x] of waiting) this.#handshakes.set(x, { check: e.check, detail: e.message });
      throw e;
    }
    spend(id);
    // An entry written before `as` was kept: unknown, so the notice goes (#next `first`).
    const answered = waiting.find(([x]) => x === id)[1], held = answered.as ?? null;
    const namedEv = [], c = renamed(store, store.lookup(res.did), answered, namedEv);
    if (!answered.named && c.name === answered.name && c.name_from === undefined && !res.rekeyed) { c.name_from = 'auto'; store.save(); }
    const s = session({ me: { did: me.did, current_did: me.current_did, sign: me.sign }, peer: c, K: hexToBytes(res.pair_key) });
    const pub = answered.public ? { public: true, words_checked: Boolean(answered.words) } : {};
    const events = [this.#note(st, now, { type: 'paired', did: c.did, name: c.name, current_did: c.current_did, rekeyed: res.rekeyed, fingerprint: wordsOf(res.pair_key), ...pub }), ...namedEv];
    try { acceptPrekeys(s, reply.prekeys, now); } catch (e) {
      if (!(e instanceof MsgError)) throw e;
      events.push({ type: 'dropped', check: e.check, detail: `the reply's prekeys: ${e.message}` });
    }
    st.peers[c.did] = { session: dumpSession(s), announced: held, known: held, outbox: st.peers[c.did]?.outbox ?? [], prekeys_resend: false, prekeys_iat: 0, ...pinOf(st.peers[c.did]) };
    this.#tellName(st, c.did);
    for (const [x] of waiting) this.#handshakes.set(x, { contact: { name: c.name, did: c.did, current_did: c.current_did, fingerprint: wordsOf(res.pair_key), ...pub } });
    this.#routes = new Map();
    return events;
  }

  // ---- outgoing

  // The next frame to publish at this relay, saved in st.pending before it leaves: one queued
  // earlier whose topics are claimed, else per contact its rotation notice, its fresh prekeys,
  // then the outbox. Built one at a time, so a refused epoch start costs no later message.
  #next(ctx, link) {
    const { now, me, store, st } = ctx;
    // An answer or reply is worth nothing once its code has expired: the other side refuses it.
    // A reply that never left takes its half of the pairing with it.
    for (const p of st.pending) {
      if (p.control === 'reply' && p.undo && p.exp <= now) this.#emit(this.#unpair(ctx, p, { code: 'code_expired', detail: 'the reply did not reach the relay before the code expired' }));
    }
    st.pending = st.pending.filter((p) => p.exp === undefined || p.exp > now);
    // Nothing goes to a contact whose mailbox nobody held at this round's last publish to it
    // (no_reader): it would be refused alike. Its frames wait for the next round, its messages
    // unsealed in its outbox, so no epoch is begun (and no prekey spent) for nothing.
    const absent = (did) => did !== undefined && link.absent.has(did);
    const queued = st.pending.find((p) => p.relay === link.relay && (p.control === 'reply' || !absent(p.peer)) && (p.needs ?? []).every((t) => link.subscribed.has(t)));
    if (queued) return queued;
    const relay = link.relay;
    for (const c of this.#liveContacts(store, relay)) {
      const e = st.peers[c.did];
      if (!e) continue;
      // Blocked: nothing goes to them, not even what goes by itself (a bundle they asked for, a resync, a notice, operator
      // hints): each would tell them when this agent is online. Owed ones go after an unblock.
      if (store.blockedOf(c)) continue;
      // Past its expires (send): dropped unsent, waiting (no reader, no prekeys) or not.
      if (e.outbox.some((x) => x.exp !== undefined && x.exp <= now)) {
        e.outbox = e.outbox.filter((x) => {
          if (x.exp === undefined || x.exp > now) return true;
          this.#results.set(x.id, { code: 'expired', detail: `not sent before it expired (${x.exp})`, local: true });
          this.#replyMark(st, x.id, now, { code: 'expired', detail: `not sent before it expired (${x.exp})` });
          return false;
        });
      }
      if (absent(c.did)) {
        const detail = noReader(c.name);
        for (const item of e.outbox) this.#results.set(item.id, { code: null, queued: detail });
        // Said once while it lasts (a CLI agent reads it in inbox()).
        if (e.outbox.length > 0 && e.waiting !== detail) { e.waiting = detail; this.#emit(this.#note(st, now, { type: 'waiting', did: c.did, name: c.name, detail })); }
        continue;
      }
      const K = hexToBytes(c.pair_key), t = topic(K, me.did, c.did, isoWeek(now));
      const s = this.#restore(st, store, me, c.did), missing = prekeysMissing(s, now);
      // Our bundle when due, when the contact asked for it (want), when one is owed for an epoch of
      // the contact's that could not begin here (resync, RESYNC after the last such), or, at most
      // once a day while messages wait for want of the contact's, to ask for that (the header's
      // "Prekeys").
      const ask = missing !== null && e.outbox.length > 0 && now - (e.asked ?? 0) >= DAY;
      const resync = e.renew === true || (e.resync_due === true && now - (e.resync_at ?? 0) >= RESYNC);
      const told = e.known_due === true && now - (e.prekeys_iat ?? 0) >= RESYNC;
      // Under a burned K (re_pair) the notice alone goes: no bundle, no message.
      const bundle = !c.re_pair && (e.prekeys_resend || s.in.prekeys.due(now, me) || ask || resync || told);
      // The rotation notice: after this agent's own rotation (announced), and again, at most every
      // RESYNC, while the contact has not said it holds the current DID (known): before a frame
      // signed by the current key goes (a bundle, an envelope), or when the contact's frame named
      // another DID. Sent once, a notice the relay expired before the contact read it (away longer
      // than its retention) left every later envelope failing `from` there and every bundle
      // `prekeys`, acknowledged and lost, and a recovery's notice lost left the thief's key current.
      const first = e.announced !== me.current_did;
      const again = !first && (e.known ?? me.did) !== me.current_did && now - (e.noticed ?? 0) >= RESYNC
        && (e.notice_asked === true || bundle || (e.outbox.length > 0 && missing === null));
      if (first || again) {
        // After this agent's own rotation its record of the contact's spent one-time prekeys
        // cannot be trusted: a copy of this state in a thief's hands may have spent some, and an
        // epoch on one fails prekey_reused. Until the contact's fresh bundle comes (it sends one
        // when it reads this notice), epochs begin on its last-resort key, which may be reused.
        if (first && s.out.prekeys) { for (const k of s.out.prekeys.keys) s.out.used.add(k.id); this.#persist(st, s); }
        const proof = { v: V, typ: TYP_NOTICE, did: me.current_did, pair: pairId(K) };
        e.announced = me.current_did;
        e.noticed = now;
        e.notice_asked = false;
        return this.#queue(st, { relay, topic: t, bytes: seal(KIND_NOTICE, noticeKey(K, me.did, c.did), t, { bundle: chainOf(me.bundle), proof: { body: proof, sig: me.sign(proof) } }),
          kind: KIND_NOTICE, peer: c.did, control: 'notice' });
      }
      if (c.re_pair) {
        // Queued before the mark: refused here, unsealed. Noted too: the send that queued it has
        // exited, and its agent was told it goes at a later connection.
        for (const item of e.outbox.splice(0)) {
          this.#results.set(item.id, { code: 're_pair', detail: rePairWhy(c), local: true });
          this.#replyMark(st, item.id, now, { code: 're_pair', detail: rePairWhy(c) });
          this.#emit(this.#note(st, now, { type: 'refused', id: item.id, peer: c.did, name: c.name, code: 're_pair', detail: rePairWhy(c) }));
        }
        continue;
      }
      if (bundle) {
        // The contact refuses a bundle no newer than the one it holds (envelope.mjs acceptPrekeys),
        // so two issued within one second get iat one apart (checkPrekeys allows SKEW ahead).
        // known: the contact's current DID as this agent holds it, so the contact learns whether
        // its rotation notice reached us.
        const iat = Math.max(now, (e.prekeys_iat ?? 0) + 1);
        if (resync) s.in.prekeys.retireOneTime(now);
        const frame = seal(KIND_PREKEYS, prekeysKey(K, me.did, c.did), t, { prekeys: s.in.prekeys.issue(me, s.pair, iat), want: missing !== null, known: c.current_did });
        this.#persist(st, s);
        // Every bundle names the contact's current DID as held here (known): what known_due owed.
        e.prekeys_resend = false;
        e.known_due = false;
        e.prekeys_iat = iat;
        if (resync) { e.renew = false; e.resync_due = false; e.resync_at = iat; }
        if (missing !== null) e.asked = now;
        return this.#queue(st, { relay, topic: t, bytes: frame, kind: KIND_PREKEYS, peer: c.did, control: 'prekeys' });
      }
      // This agent's operator hints, once per pairing and set of operators (#onOperator).
      const mine = this.#mine(me, now), ops = mine.operators, hinted = opKey(mine, ops);
      if (ops.length > 0 && e.op_hinted !== hinted) {
        e.op_hinted = hinted;
        e.outbox.unshift({ id: randomId(), label: OPERATOR_LABEL, content: { hints: [...ops].sort().map((d) => operatorHint(K, 'hint', me.did, d)) } });
      }
      while (e.outbox.length > 0) {
        const item = e.outbox[0];
        try {
          const m = send(s, { label: item.label, content: item.spool ? this.#spooled(item.id) : item.content, silent: e.silent_peer === true && silentLabel(item.label) }, now);
          e.outbox.shift();
          if (e.waiting === noReader(c.name)) e.waiting = null;
          this.#persist(st, s);
          // item: put back in the outbox if the relay says no_reader (#refused). Plaintext at rest
          // only as long as the outbox already kept it, until the PUBACK.
          return this.#queue(st, { id: item.id, relay, topic: m.topic, bytes: m.bytes, kind: KIND.message, n: m.n, peer: c.did, item });
        } catch (err) {
          if (!(err instanceof MsgError)) throw err;
          if (err.check === 'prekeys') {
            // No epoch can begin until the contact's fresh bundle comes, asked for above: the
            // messages stay queued, said once per reason (a CLI agent reads it in inbox()).
            const detail = `messages to ${c.name} wait for its fresh prekeys (${err.message}); asked for, at most once a day: they go once it answers`;
            if (e.waiting !== err.message) { e.waiting = err.message; this.#emit(this.#note(st, now, { type: 'waiting', did: c.did, name: c.name, detail })); }
            for (const x of e.outbox) this.#results.set(x.id, { code: null, queued: detail });
            break;
          }
          // Refused here, before sending (message_too_large, revoked): never reported as the relay's word.
          e.outbox.shift();
          this.#results.set(item.id, { code: err.check, detail: err.message, local: true });
          this.#replyMark(st, item.id, now, { code: err.check, detail: err.message });
        }
      }
    }
    // A round here went through to its end (sendStatus: "no connection to the relay since").
    (st.relays[relay] ??= { proven: false, claims: {} }).round = now;
    return null;
  }

  // A publish the relay acknowledged but refused ($sigelo/notice). → true when the frame stays
  // pending, to go again next round.
  #refused(ctx, e, r) {
    const { me, store, st } = ctx;
    // The relay holds no proof of work from this identity (it forgot it with an idle account): the
    // frame stays pending and goes after a login with a proof (#flush closes this connection).
    if (r.code === 'pow') { (st.relays[e.relay] ??= { proven: false, claims: {} }).proven = false; return true; }
    if (e.control === 'reply') {
      if (REPLY_RETRY.has(r.code)) return true;
      // Before this, a refused reply left the inviter with a contact that never heard of her.
      if (e.undo) this.#emit(this.#unpair(ctx, e, { code: r.code, detail: `the relay refused the reply (${relaySays(r.detail)})` }));
      return false;
    }
    const p = e.peer && st.peers[e.peer];
    if (!p) return false;
    // A notice the relay refused goes again next round (#next, `again`); its prekeys were marked
    // used when it was first queued.
    if (e.control === 'notice') { p.noticed = 0; p.notice_asked = true; }
    if (e.control === 'prekeys') p.prekeys_resend = true;
    // The epoch's first envelope stored nothing: the next message begins a new epoch, and the
    // one-time prekey goes back to the pool (envelope.mjs restartEpoch), so a run of refusals spends
    // none of the contact's keys.
    if (e.kind === KIND.message && e.n === 0) {
      const s = this.#restore(st, store, me, e.peer);
      if (s) { restartEpoch(s, unb64(e.bytes)); this.#persist(st, s); }
    }
    // Nobody holds the contact's mailbox: the message goes back to the front of its outbox, to be
    // sealed again for the week it then goes in (the header's "Mailboxes"). Sealed bytes kept for
    // later could name a week whose mailbox the reader never claims again. An entry written by an
    // earlier version has no item: refused, as it was.
    if (e.kind === KIND.message && r.code === 'no_reader' && e.item) p.outbox.unshift(e.item);
    return false;
  }

  #nameOf(did) { try { return this.#read(({ store }) => store.lookup(did)?.name) ?? 'the contact'; } catch { return 'the contact'; } }

  async #throttle(link) {
    for (;;) {
      const t = Date.now();
      link.tokens = Math.min(RATE.burst, link.tokens + ((t - link.at) / 1000) * RATE.perSecond);
      link.at = t;
      if (link.tokens >= 1) { link.tokens -= 1; return; }
      await sleep(Math.ceil(((1 - link.tokens) / RATE.perSecond) * 1000));
    }
  }

  // One publish in flight per connection, so a notice that arrives before its PUBACK is its refusal:
  // the relay writes a refusal's notice before the PUBACK (relay/mailbox.mjs). A notice naming
  // another packet id (`id`) is not this publish's: a late one taken for it misread the next
  // message as refused (its epoch restarted, its prekey put back, its contact marked absent).
  // Nothing leaves before the state that sent it is committed (platform.flush): an envelope whose
  // ratchet step a crash lost would be sent again under the same key, a replay at the reader.
  async #publish(link, t, bytes, retain = false) {
    await this.platform.flush();
    link.collect = [];
    try {
      const id = await link.request('PUBACK', (cb) => link.client.publish(t, bytes, { qos: 1, retain }, (err, packet) => (err ? cb(new MsgError('connect', err.message)) : cb(null, packet?.messageId))));
      const mine = (n) => PUBLISH_CODES.has(n.code) && (n.id === undefined || n.id === id);
      for (const n of link.collect) if (!mine(n)) this.#emit({ type: 'notice', relay: link.relay, code: n.code, detail: n.detail });
      return link.collect.find(mine) ?? null;
    } finally { link.collect = null; }
  }

  async #flush(link) {
    try { await this.#flushing(link); } finally { try { this.#locked(({ st }) => this.#sweepSpool(st)); } catch {} }
  }

  async #flushing(link) {
    // One mirror per standby per round (multi-device §3): the Items kept since the last one.
    this.#mirrorOn ??= this.#read(({ st }) => (st.mirror?.to?.length ?? 0) > 0);
    if (this.#mirrorOn) this.#locked((ctx) => this.#mirrorRound(ctx));
    for (;;) {
      if (!link.up) return;
      const e = this.#locked((ctx) => this.#next(ctx, link));
      if (!e) return;
      await this.#throttle(link);
      let r;
      try { r = await this.#publish(link, e.topic, unb64(e.bytes)); } catch (err) {
        // Still pending: published again at the next connection; a duplicate fails `replay` there.
        this.#emit({ type: 'error', relay: link.relay, check: err.check ?? 'publish', detail: err.message });
        return;
      }
      this.#locked((ctx) => {
        if (r && this.#refused(ctx, e, r)) return;
        ctx.st.pending = ctx.st.pending.filter((p) => p.id !== e.id);
        // An answer the relay took in time: kept for its inviter until the deadline after the code's exp (store.mjs until).
        if (!r && e.control === 'answer' && typeof e.accept === 'string') ctx.store.answered(e.accept);
        // A reply's part: published, or refused; back in the outbox (no reader): still queued.
        if (e.kind === KIND.message && !(r?.code === 'no_reader' && e.item !== undefined)) this.#replyMark(ctx.st, e.id, ctx.now, r && { code: r.code, detail: r.detail });
      });
      if (r?.code === 'pow') { link.pow = true; link.closing = true; link.client.end(true); return; }   // log in again, with the proof (#connect, #closed)
      if (r?.code === 'no_reader' && e.peer !== undefined && e.control !== 'reply') link.absent.add(e.peer);
      // A message the relay had no reader for is back in its outbox (#refused): queued, not refused.
      const back = r?.code === 'no_reader' && e.kind === KIND.message && e.item !== undefined;
      if (e.control === undefined || e.control === 'answer') this.#results.set(e.id, back ? { code: null, queued: noReader(this.#nameOf(e.peer)) } : r ?? { code: null });   // what a verb waits for
      const receipt = e.item?.label === SEEN_LABEL ? { receipt: true } : {};
      this.#emit(back ? { type: 'queued', id: e.id, peer: e.peer, code: r.code, detail: r.detail, ...receipt }
        : r ? { type: 'refused', id: e.id, peer: e.peer, control: e.control, code: r.code, ...(r.side && { side: r.side }), detail: r.detail, ...receipt } : { type: 'sent', id: e.id, peer: e.peer, control: e.control, ...receipt });
      // A refusal stops this round: what follows would be refused alike (a quota, the rate brake),
      // and a control frame would be queued again at once. The next round retries. A mailbox
      // nobody holds stops only what goes to that contact (absent, #next).
      if (r && r.code !== 'no_reader') return;
    }
  }

  async #subscribe(link, items) {
    const reasons = new Set(), now = this.clock();
    let rated = null;
    for (let i = 0; i < items.length; i += MAX_TOPICS) {
      // The relay's brake refused a topic: every later one would be refused alike, and each
      // refusal is a strike (500 in a minute close the connection). They wait for the next round.
      if (rated) {
        for (const x of items.slice(i)) { link.refused.set(x.topic, now); this.#refusedTopics.set(x.topic, rated); }
        reasons.add(rated);
        break;
      }
      const chunk = items.slice(i, i + MAX_TOPICS);
      link.collect = [];
      let granted, notes;
      try {
        granted = await link.request('SUBACK', (cb) => link.client.subscribe(chunk.map((x) => x.topic), { qos: 1 }, (err, _subs, packet) =>
          (packet?.granted ? cb(null, packet.granted) : cb(new MsgError('connect', err?.message ?? 'no SUBACK')))));
        notes = link.collect;
      } finally { link.collect = null; }
      // One reason for every topic this packet had refused: the notices do not name their topic.
      const why = notes.find((n) => SUBSCRIBE_CODES.has(n.code)) ?? { code: 'subscribe', detail: 'refused by the relay' };
      for (const n of notes) if (!SUBSCRIBE_CODES.has(n.code)) this.#emit({ type: 'notice', relay: link.relay, ...n });
      chunk.forEach((x, j) => {
        if (granted[j] === 1) { link.subscribed.add(x.topic); this.#claimed.add(x.topic); this.#refusedTopics.delete(x.topic); return; }
        link.refused.set(x.topic, now);
        this.#refusedTopics.set(x.topic, why);
        reasons.add(why);
      });
      rated = notes.find((n) => n.code === 'rate') ?? null;
    }
    const pow = [...reasons].some((r) => r.code === 'pow');
    this.#locked(({ st }) => {
      const r = (st.relays[link.relay] ??= { proven: false, claims: {} });
      for (const x of items) if (x.peer && link.subscribed.has(x.topic)) r.claims[x.topic] = { peer: x.peer, until: x.until };
      // The relay has no proof of work from this identity (it never had one, or forgot it).
      if (pow) r.proven = false;
    });
    // Log in again, with the proof (#connect, #closed).
    if (pow) { link.pow = true; link.closing = true; link.client.end(true); return; }
    for (const r of reasons) this.#emit({ type: 'notice', relay: link.relay, ...r });
  }

  // UNSUBSCRIBE gives a claim up, and what is queued on it. A refused one ("rate") stays claimed:
  // it is tried again next round.
  async #unsubscribe(link, topics) {
    let refused = false;
    for (let i = 0; i < topics.length; i += MAX_TOPICS) {
      link.collect = [];
      try {
        await link.request('UNSUBACK', (cb) => link.client.unsubscribe(topics.slice(i, i + MAX_TOPICS), (err) => cb(err && new MsgError('connect', err.message))));
        refused ||= link.collect.some((n) => n.code === 'rate');
      } finally { link.collect = null; }
      if (refused) break;   // the rest would be refused alike, each a strike (#subscribe)
    }
    if (refused) return;
    this.#locked(({ st }) => { const claims = st.relays[link.relay]?.claims ?? {}; for (const t of topics) delete claims[t]; });
    for (const t of topics) link.subscribed.delete(t);
  }

  // One round at a relay: claim what is wanted, give up what has expired or was forgotten, then
  // publish. Claims come first: a reply or a first message must find the other side's topic held.
  async #refresh(relay) {
    const link = this.#links.get(relay);
    if (!link?.up) return;
    const { want, stale } = this.#read(({ now, me, store, st }) => {
      const live = (d) => { const c = store.lookup(d); return Boolean(c && !c.revoked); };
      return { want: this.#want({ now, me, store }, relay), stale: Object.entries(st.relays[relay]?.claims ?? {}).filter(([, x]) => x.until < now || !live(x.peer)).map(([t]) => t) };
    });
    const now = this.clock(), refusedLately = (t) => link.refused.has(t) && now - link.refused.get(t) < ASK_AGAIN;
    const fresh = want.filter((w) => !link.subscribed.has(w.topic) && !refusedLately(w.topic));
    if (fresh.length > 0) await this.#subscribe(link, fresh);
    if (!link.up) return;
    // UNSUBSCRIBE deletes what is queued on the topic (relay/db.mjs release). Only once deliveries
    // have stopped: a relay keeping messages longer than this agent thinks (a Pro reader run with
    // the free tier's retention) has then delivered them. #session ends with such a round.
    if (stale.length > 0 && link.quiet) await this.#unsubscribe(link, stale);
    if (!link.up) return;
    await this.#presence(link);
    if (!link.up) return;
    if (link.own) await this.#laneRound(link);
    if (!link.up) return;
    await this.#pushOut(link);
    await this.#flush(link);
  }

  // A home group's row received: acknowledged at a home relay that asks for it (GET /challenge home_seen: 1; the open said
  // seen: true, group2.mjs), the newest seq of each group, one request a group per SEEN_MS at most, never answered. A row
  // left unacknowledged there wakes this phone (relay/home.mjs "Acknowledged rows"): a page frozen with its socket up.
  #seenLater(link, topic, seq) {
    if (!link.homeSeen) return;
    const due = (link.seenDue ??= new Map());
    if ((due.get(topic) ?? 0) < seq) due.set(topic, seq);
    if (link.seenTimer) return;
    link.seenTimer = setTimeout(() => {
      link.seenTimer = null;
      const l = [...due];
      due.clear();
      if (!link.up) return;
      for (const [g, n] of l) { try { link.client.publish(HOME_TOPIC, utf8ToBytes(JSON.stringify({ v: HOME_V, typ: 'seen', topic: g, seq: n })), { qos: 1 }, () => {}); } catch { /* the session closing */ } }
    }, SEEN_MS);
    link.seenTimer.unref?.();
  }

  // The push registration (setPush) at this agent's own relay, once per connection and again when it
  // changes: the JSON {v, endpoint, p256dh, auth}, or an empty payload (off). A relay that does not
  // say it takes them is sent nothing (state unsupported); a refusal is kept, not retried this connection.
  // At a home relay (setHomes) the same, its state said by the event alone (home: true): pushStatus() is the own relay's.
  async #pushOut(link) {
    if (this.#push === undefined) return;
    const home = !link.own && this.#started && this.#homesNow().includes(link.relay);
    if (!link.own && !home) return;
    // "wake": 1 (kinds and the device's answer, relay/push.mjs) only where the relay says it takes it, and the app asked.
    const { wake, ...reg } = this.#push ?? {};
    const bytes = this.#push === null ? '' : canonicalize({ v: PUSH_V, ...reg, ...(wake && link.pushWake && { wake: 1 }) });
    if (link.pushSent === bytes) return;
    link.pushSent = bytes;
    const says = (x) => (home ? this.#emit({ type: 'push', ...x, home: true }) : this.#pushSays(x));
    if (!link.push) { says({ state: 'unsupported', relay: link.relay }); return; }
    await this.#throttle(link);
    const r = await this.#publish(link, PUSH_TOPIC, utf8ToBytes(bytes));
    if (r) { this.#emit({ type: 'notice', relay: link.relay, code: r.code, detail: r.detail }); says({ state: 'refused', relay: link.relay, code: r.code, detail: r.detail }); return; }
    says({ state: this.#push === null ? 'off' : 'registered', relay: link.relay, at: this.clock() });
  }
  #pushSays(x) { this.#pushState = x; this.#emit({ type: 'push', ...x }); }

  /**
   * A phone app's UnifiedPush registration for this agent's own relay (apps/agent/UI-API.md "Push", relay/push.mjs): { endpoint (https),
   * p256dh, auth (base64url) } to register, null to remove it there; sent at once when connected, else at the next login,
   * and again at every login. Never called: nothing is sent (a computer, the GTK app). → pushStatus().
   */
  setPush(reg) {
    if (reg !== null) {
      const fine = reg && typeof reg === 'object' && ['auth,endpoint,p256dh', 'auth,endpoint,p256dh,wake'].includes(Object.keys(reg).sort().join()) && (reg.wake === undefined || reg.wake === true)
        && typeof reg.endpoint === 'string' && /^https:\/\//.test(reg.endpoint) && reg.endpoint.length <= 1024 && [reg.p256dh, reg.auth].every((x) => typeof x === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(x));
      if (!fine) fail('push', 'a push registration is {endpoint: an https URL, p256dh, auth: base64url, wake?: true}, or null');
      reg = { endpoint: reg.endpoint, p256dh: reg.p256dh, auth: reg.auth, ...(reg.wake === true && { wake: true }) };
    }
    const same = canonicalize(reg) === canonicalize(this.#push ?? null) && this.#push !== undefined;
    this.#push = reg;
    if (!same) {
      this.#pushState = { state: 'pending', relay: this.relay };
      if (this.#links.get(this.relay)?.up) this.#refreshSoon(this.relay);
      for (const h of this.#started ? this.#homesNow() : []) if (h !== this.relay && this.#links.get(h)?.up) this.#refreshSoon(h);
    }
    return this.pushStatus();
  }

  /** → { state: 'none' (never set) | 'pending' | 'registered' | 'off' | 'refused' | 'unsupported', relay?, at?, code?, detail? }. */
  pushStatus() { return { ...this.#pushState }; }

  /**
   * Settings → Notifications → Check: this agent's own relay asked for one test wake to the registered endpoint in about 30 s
   * (relay/push.mjs TEST_MS; {v, test: true} on $sigelo/push), past its dedupe: the phone shows that a push came. → { asked:
   * true }. Refused: not_connected (no session up now), push (the relay takes no push, has no registration, one a minute, or
   * a relay before tests: its why).
   */
  /** The HTTP bases of the relays this carrier registers push at (its own, then its home relays): where a phone answers a wake (POST /push/ack). */
  pushRelays() {
    const rs = [this.relay, ...(this.#started ? this.#homesNow() : [])].filter((r, i, a) => a.indexOf(r) === i);
    return rs.map((r) => { try { return endpointOf(r, this.endpoints).http; } catch { return null; } }).filter(Boolean);
  }

  async pushTest() {
    const link = this.#links.get(this.relay);
    if (!link?.up) fail('not_connected', 'not connected to the relay now: try again once connected');
    if (!link.push) fail('push', 'this relay does not take push');
    await this.#throttle(link);
    const r = await this.#publish(link, PUSH_TOPIC, utf8ToBytes(canonicalize({ v: PUSH_V, test: true })));
    if (r) fail('push', String(r.detail ?? r.code));
    return { asked: true };
  }

  /**
   * A TURN server for a call or a transfer starting now (relay/turn.mjs): { urls, username, credential, exp } from this agent's
   * own relay, asked over its session (one publish, in the queue of the session's work: one request in flight), kept until
   * TURN_KEEP_S before exp. null where the relay gives none, the session is down, or no answer within TURN_WAIT_MS: the
   * caller goes on with STUN alone.
   */
  async turnServer() {
    const t = this.#turn;
    if (t && t.exp - TURN_KEEP_S > this.clock()) return { ...t };
    const link = this.#links.get(this.relay);
    if (!link?.up || !link.turn) return null;
    const asked = new Promise((resolve) => {
      this.#later(async () => {
        if (!link.up) return resolve(null);
        link.turnGot = null;
        let r = null;
        try { r = await this.#publish(link, TURN_TOPIC, new Uint8Array(0)); } catch { return resolve(null); }
        const got = link.turnGot;
        link.turnGot = null;
        if (r) this.#emit({ type: 'notice', relay: link.relay, code: r.code, detail: r.detail });
        resolve(r ? null : got);
      });
    });
    const got = await Promise.race([asked, sleep(TURN_WAIT_MS).then(() => null)]);
    if (got) this.#turn = got;
    return got ? { ...got } : null;
  }

  // Presence at one relay (the header's "Presence"): each contact's marker toward this agent read
  // (QoS 0: a marker is never queued); this agent's published toward those who may see it, once
  // per connection, by a started carrier only (its CONNECT set the will); cleared toward any other.
  // A refusal stops the round: the next round tries again.
  async #presence(link) {
    const { want, out, clear } = this.#read(({ now, me, store, st }) => {
      const cs = this.#liveContacts(store, link.relay).filter((c) => !c.re_pair);
      // Read by a started carrier only: what a session reads is forgotten when it closes (#closed),
      // so a short one (a CLI verb, an MCP call) would spend one subscribe per contact on the relay's
      // brake (allowance.mjs RATE.subscribe, 256 at once) for nothing, and verbs in quick succession
      // were refused rate.
      const want = link.will ? cs.map((c) => presenceTopic(hexToBytes(c.pair_key), c.did, me.did)) : [];
      const out = link.will ? cs.filter((c) => store.presenceOf(c, now) !== 'deny').map((c) => {
        const K = hexToBytes(c.pair_key), t = presenceTopic(K, me.did, c.did);
        return { did: c.did, topic: t, key: presenceKey(K, me.did, c.did) };
      }) : [];
      // Cleared: a marker toward a contact that may no longer see it, gone or denied (any session).
      const sees = new Set(cs.filter((c) => store.presenceOf(c, now) !== 'deny').map((c) => c.did));
      const clear = Object.entries(st.presence_out ?? {}).filter(([, x]) => x.relay === link.relay && !sees.has(x.did)).map(([t]) => t);
      return { want, out, clear };
    });
    const fresh = want.filter((t) => !link.presenceIn.has(t));
    for (let i = 0; i < fresh.length && link.up; i += MAX_TOPICS) {
      const chunk = fresh.slice(i, i + MAX_TOPICS);
      link.collect = [];
      let granted, notes;
      try {
        granted = await link.request('SUBACK', (cb) => link.client.subscribe(chunk, { qos: 0 }, (err, _subs, packet) =>
          (packet?.granted ? cb(null, packet.granted) : cb(new MsgError('connect', err?.message ?? 'no SUBACK')))));
        notes = link.collect;
      } finally { link.collect = null; }
      chunk.forEach((t, j) => { if (granted[j] !== 128) link.presenceIn.add(t); });
      for (const n of notes) this.#emit({ type: 'notice', relay: link.relay, ...n });
      if (notes.some((n) => n.code === 'rate')) return;
    }
    const note = (topic, x) => this.#locked(({ st }) => { const o = (st.presence_out ??= {}); if (x) o[topic] = x; else delete o[topic]; });
    for (const x of out) {
      if (!link.up) return;
      if (link.presenceOut.has(x.topic)) continue;
      await this.#throttle(link);
      const r = await this.#publish(link, x.topic, seal(KIND_PRESENCE, x.key, x.topic, { v: PRESENCE_V, state: 'online', since: link.onlineAt }), true);
      if (r) { this.#emit({ type: 'notice', relay: link.relay, code: r.code, detail: r.detail }); return; }
      link.presenceOut.set(x.topic, x.did);
      note(x.topic, { relay: link.relay, did: x.did });
    }
    for (const t of clear) {
      if (!link.up) return;
      await this.#throttle(link);
      const r = await this.#publish(link, t, new Uint8Array(0), true);
      if (r && r.code !== 'presence_taken') { this.#emit({ type: 'notice', relay: link.relay, code: r.code, detail: r.detail }); return; }
      link.presenceOut.delete(t);
      note(t, null);
    }
  }

  // Work runs one item at a time, after the delivery that queued it is acknowledged: a SUBACK or
  // PUBACK it waits for is handled only once the packet before it is.
  #later(fn) {
    this.#busy++;
    this.#work = this.#work.then(fn).catch((e) => this.#emit({ type: 'error', check: e.check ?? 'internal', detail: e.message }))
      .finally(() => { this.#busy--; this.#lastWork = Date.now(); });
  }
  async #drain() { while (this.#busy > 0) await this.#work; }
  // A round for this relay, unless one is already queued and not yet begun: a burst of deliveries
  // costs one round, not one each.
  #refreshSoon(relay) {
    if (this.#soon.has(relay)) return;
    this.#soon.add(relay);
    this.#later(() => { this.#soon.delete(relay); return this.#refresh(relay); });
  }

  // Until queued work is done and nothing has arrived for QUIET ms (and `until()` holds), or max ms.
  async #idle({ max = DRAIN, until = null, down = null } = {}) {
    const end = Date.now() + max;
    for (;;) {
      await this.#drain();
      if (down?.()) return;
      const last = Math.max(this.#lastWork, ...[...this.#links.values()].map((l) => l.lastIn));
      if (Date.now() - last >= QUIET && (!until || until())) return;
      if (Date.now() >= end) return;
      await sleep(50);
    }
  }

  // ---- connections

  async #credentials(relay, ep, started) {
    // A login with a proof of work that a busy relay turned away "rate" before spending its nonce
    // (#dial; relay/pow.mjs): sent again as it is while that nonce lives, no search spent twice.
    const spare = this.#spare.get(relay);
    this.#spare.delete(relay);
    if (spare && spare.until > Date.now()) return spare;
    const { me, proven } = this.#read(({ me, st }) => ({ me, proven: st.relays[relay]?.proven === true }));
    const powMax = relay === this.relay ? POW_MAX : POW_MAX_OTHER;
    const issued = Date.now();
    const r = await http(this.platform, `${ep.http}/challenge?did=${encodeURIComponent(me.current_did)}${!proven && this.enrolHash ? `&enrol=${this.enrolHash}` : ''}`);
    this.#clockFrom(relay, r);
    if (r.status === 429) refuse('rate', `the relay ${relay} turned the login away: too many logins from this network (${relaySays(r.body?.error ?? r.body?.detail)}): ${retryIn(r, 'a minute')}, then try again`, r);
    // Any other status is no answer about this agent (nginx says 502 while the relay restarts):
    // `connect`, retried. `challenge`, which no retry fixes, is a 200 that is not this relay's
    // challenge for this agent.
    if (r.status !== 200) refuse('connect', `${relay}: ${statusWhy(r, 'GET /challenge')}`, r);
    const ch = r.body?.challenge;
    if (!exact(ch, ['v', 'typ', 'did', 'relay', 'nonce']) || ch.v !== LOGIN_V || ch.typ !== TYP_LOGIN || typeof ch.nonce !== 'string' || ch.nonce.length > 128) {
      fail('challenge', `GET /challenge did not answer a login body {v: "${LOGIN_V}", typ: "${TYP_LOGIN}", did, relay, nonce}`);
    }
    if (ch.did !== me.current_did) fail('challenge', 'the login body names another DID');
    // relay is the relay's own name: a login for any other would let whoever answered here log in
    // as this agent there (the relay login).
    if (ch.relay !== relay) fail('challenge', `relay ${JSON.stringify(ch.relay)} is not this relay's name, ${relay}`);
    // Signed as built here, never as received; its typ is one no challenge signer produces (a SPEC
    // §5.2 challenge for this relay, got by a world from sign-challenge, logs in nobody).
    const body = { v: LOGIN_V, typ: TYP_LOGIN, did: me.current_did, relay, nonce: ch.nonce }, sig = me.sign(body);
    if (!verifySig(me.genesis.key, body, sig)) fail('identity', 'this agent\'s secret does not match its current genesis key');
    if (canonicalize(body) !== canonicalize(ch)) fail('challenge', 'not the login body this agent signs');
    let pow;
    if (!proven) {
      const bits = r.body.pow_bits;
      if (!Number.isSafeInteger(bits) || bits < 0 || bits > powMax) {
        // No retry asks less of this client: permanent for this relay (#retry, accept).
        const e = new MsgError('pow', `the relay asks ${JSON.stringify(bits)} bits of proof of work; this client spends at most ${powMax} at ${relay === this.relay ? 'its own relay' : 'a relay other than its own (SIGELO_RELAY)'}: try again later`);
        e.permanent = true;
        throw e;
      }
      // The function the relay states beside the bits: one this client does not compute is not
      // searched for (a relay of sigelo-relay-pow/0, SHA-256, or one asking more memory than POW_COST).
      const cost = bits === 0 ? POW_COST : powCost(r.body.pow);
      if (cost === null) {
        const e = new MsgError('pow', `the relay asks a proof of work this client does not compute (${JSON.stringify(r.body.pow ?? null).slice(0, 200)}); it computes {v: 1, alg: "argon2id"} at up to ${POW_COST.m} KiB, ${POW_COST.t} passes, 1 lane: update this client, or the relay`);
        e.permanent = true;
        throw e;
      }
      // A search of 0 bits costs nothing and is not counted.
      if (bits > 0) this.#locked(({ now, st }) => {
        const at = (st.relays[relay] ??= { proven: false, claims: {} }), recent = (at.searches ?? []).filter((t) => t > now - DAY);
        if (recent.length >= POW_SEARCHES && started !== 'confirmed') {
          const next = recent[0] + DAY;
          // The human started it: never refused, asked once (the page: "Go on?"), then `confirmed`.
          if (started === 'user') {
            const nth = ORDINAL[recent.length] ?? `${recent.length + 1}th`;
            throw Object.assign(new MsgError('pow_confirm', `${nth[0].toUpperCase()}${nth.slice(1)} setup at this relay (${relay}) today, up to 2 minutes. Go on?`), { permanent: true, relay, next });
          }
          // Automatic: permanent like the bits above, no backoff loop; a timer tries again at `next` (#retry).
          const e = new MsgError('pow', `setup paused at ${relay}: ${recent.length} proof-of-work searches today, the most this client spends by itself. Next automatic try at ${hhmmUtc(next)} UTC (${new Date(next * 1000).toISOString()}); nothing is lost meanwhile, and a try you start goes now (a search is spent once per identity, and again only when a login with it got no answer)`);
          throw Object.assign(e, { permanent: true, relay, next });
        }
        at.searches = [...recent, now];
      });
      const t0 = Date.now();
      if (bits > 0) this.#emit({ type: 'pow', relay, bits, m: cost.m, t: cost.t });
      pow = await solvePow(relay, me.did, ch.nonce, bits, t0 + POW_MS, this.platform.pow, cost)
        ?? fail('pow', `no ${bits}-bit proof of work found within ${POW_MS / 1000} s on this machine (${2 ** bits} Argon2id evaluations on average, ~${Math.round((2 ** bits * POW_EVAL_MS * cost.m * cost.t) / (POW_COST.m * POW_COST.t) / 1000)} s on a phone): try again, or later (the relay raises it under load)`);
      if (bits > 0) this.#emit({ type: 'pow_done', relay, bits, ms: Date.now() - t0 });
    }
    const password = canonicalize({ v: LOGIN_V, nonce: ch.nonce, sig, bundle: loginBundle(me.bundle, relay), ...(pow !== undefined && { pow }) });
    // until: this login's nonce is good till about then (#dial keeps it for a retry after "rate").
    return { username: me.current_did, clientId: clientIdOf(me.did), password, pow, until: issued + POW_MS, push: r.body?.push === PUSH_V, pushWake: r.body?.push_wake === 1, turn: r.body?.turn === TURN_V, homeSeen: r.body?.home_seen === 1 };
  }

  // How long this agent's own relay keeps a message on the free tier (relay.json), when
  // the constructor was not told: asked once, beside the first login's challenge. Any failure (no
  // such file, a relay on loopback, a value out of range) keeps RETENTION_DAYS. Before the first
  // claim, so the weeks claimed behind (#weeks) follow it.
  async #relayInfo(ep) {
    this.#ask = false;
    try {
      const r = await http(this.platform, `${ep.http}/relay.json`);
      this.#clockFrom(this.relay, r);
      const n = r.status === 200 ? retentionOf(r.body) : null;
      if (n !== null) this.retention = n * DAY;
    } catch {}
  }

  get retentionDays() { return this.retention / DAY; }
  /** The group tier this agent's relay told its last login ({tier, groups: {max, members}}), or null (group.mjs tierOf). */
  get groupTier() { try { return this.#read(({ st }) => st.group_tier?.[this.relay] ?? null); } catch { return null; } }

  // The relay's clock less this agent's (this.clock), in seconds, from an answer r of relay: its
  // Date header (whole seconds, so +0.5) taken as of the middle of the round trip.
  #clockFrom(relay, r) {
    if (r?.date == null) return;
    const now = this.clock();
    this.#clocks.set(relay, { offset: Math.round((r.date + 500 - r.rtt / 2) / 1000 - now), checked: now });
  }

  /** { relay, offset, checked } as last measured at relay (a login, relay.json, a short code), or null. offset: seconds, relay minus local. */
  clockOffset(relay = this.relay) {
    const c = this.#clocks.get(relay);
    return c ? { relay, ...c } : null;
  }

  /** Measures the offset now at this agent's own relay (GET /relay.json). → clockOffset(); throws as a relay that does not answer does. */
  async checkClock() {
    this.#clockFrom(this.relay, await http(this.platform, `${endpointOf(this.relay, this.endpoints).http}/relay.json`));
    return this.clockOffset();
  }

  async #dial(relay, started) {
    const ep = endpointOf(relay, this.endpoints), link = new Link(relay, relay === this.relay, this.ackMs);
    const info = link.own && this.#ask ? this.#relayInfo(ep) : null;
    const creds = await this.#credentials(relay, ep, started);
    // A started carrier says it is online (the header's "Presence"): the relay says offline after.
    if (this.#started) { creds.will = { topic: PRESENCE_WILL, payload: 'offline', qos: 0, retain: false }; link.will = true; }
    await info;
    // The transport (the header's "Transport"): auto tries ep.mqtt for PROBE_MS, then the WebSocket
    // endpoint, and keeps to it for the rest of the process (FELL_BACK). Only a dial that got no
    // CONNACK at all falls back: a refusal by name (its return code) is the relay's answer, on
    // either transport. Both are TLS; nothing falls back to a plain connection.
    const onPacket = (packet) => this.#onPacket(link, packet);
    const probe = this.transport === 'auto' && !FELL_BACK.has(ep.mqtt) && /^mqtts?:/.test(ep.mqtt);
    let url = this.transport === 'wss' ? await wsEndpoint(this.platform, ep) : this.transport === 'auto' ? FELL_BACK.get(ep.mqtt) ?? ep.mqtt : ep.mqtt;
    // A cut connection is this client's own refusal: no POST /check may rename it. A login the relay
    // took (POST /check: ok) whose answer was lost proved its work there: proven, so the next login
    // spends no search (POW_SEARCHES) on an identity the relay holds.
    const why = async (e) => {
      const n = await named(this.platform, ep, creds, e);
      if (n.accepted && creds.pow !== undefined) this.#locked(({ st }) => { (st.relays[relay] ??= { proven: false, claims: {} }).proven = true; });
      return n;
    };
    try {
      try { await mqttConnect(this.platform, url, creds, link, onPacket, probe ? PROBE_MS : CONNECT_MS); } catch (e) {
        if (!probe || link.cut || typeof e.code === 'number') throw link.cut ?? await why(e);
        url = await wsEndpoint(this.platform, ep);
        try { await mqttConnect(this.platform, url, creds, link, onPacket); } catch (e2) { throw link.cut ?? await why(e2); }
        FELL_BACK.set(ep.mqtt, url);
        this.#emit({ type: 'transport', relay, transport: 'wss', detail: `${ep.mqtt} gave no CONNACK within ${PROBE_MS / 1000} s (${e.message}): MQTT over WebSocket at ${url} for the rest of this process` });
      }
    } catch (e) {
      // "rate" with a proof of work: the relay was checking as many proofs as it holds and refused
      // before spending the nonce (relay/pow.mjs), so this very login is good for the next try.
      if (e?.check === 'rate' && creds.pow !== undefined && creds.until > Date.now()) this.#spare.set(relay, creds);
      throw e;
    }
    // A close right after CONNACK (a cut in the same read) reached no listener of this connection.
    if (!link.client.connected) throw link.cut ?? new MsgError('connect', 'the relay closed the connection');
    // Deliveries are counted from here (quiet), not from before the login: a proof-of-work search
    // of seconds would read as a drained queue, and give up stale claims before what they hold came.
    link.since = Date.now(); link.onlineAt = this.clock(); link.push = creds.push === true; link.pushWake = creds.pushWake === true; link.turn = creds.turn === true; link.homeSeen = creds.homeSeen === true;
    if (creds.pow !== undefined) this.#locked(({ st }) => { (st.relays[relay] ??= { proven: false, claims: {} }).proven = true; });
    link.client.on('error', () => {});   // a close follows
    link.client.on('close', () => this.#closed(link));
    link.dead = (l) => this.#dead(l);
    this.#links.set(relay, link);
    try {
      await link.request('SUBACK', (cb) => link.client.subscribe(NOTICE, { qos: 0 }, (err) => cb(err && new MsgError('connect', err.message))));
    } catch (e) {
      // No SUBACK: the login held, the session does not. Not left as this relay's link (it looked up, so every retry and wake
      // passed it by, 'connected' never came, the page said "Not connected" until restarted): cut, and the caller's retry dials.
      if (this.#links.get(relay) === link) this.#links.delete(relay);
      link.closing = true;
      try { link.client.end(true); } catch {}
      throw e;
    }
    if (this.#reconnecting.delete(relay)) this.#emit({ type: 'reconnecting', relay, on: false });
    this.#emit({ type: 'connected', relay });
    if (this.#started && this.#homesNow().includes(relay)) this.#emit({ type: 'home', relay });
    return link;
  }

  // One login at a time per relay (#connecting: relay → the dial under way). A second dial with the same client id while
  // one is under way (a started carrier's own retry, and a verb's #session or relayHttp beside it) makes the relay end
  // the other (one session per client id): one of the two failed "the connection to the relay closed". A login asked
  // while one is under way waits for it and takes its link; failed, it dials its own after. The hold covers the dial
  // alone, not the first round after it (#drain): that round's publish on a socket that dies as it goes out waits for
  // the liveness ping's cut, and a relay held that long is one #closed and #dead would not dial again (the hold said a
  // login was under way): the cut waited the backoff (30 to 60 s) for nothing.
  async #connect(relay, started) {
    const have = this.#links.get(relay);
    if (have?.up) return have;
    const busy = this.#connecting.get(relay);
    if (busy) {
      try { await busy; } catch {}
      const up = this.#links.get(relay);
      if (up?.up) return up;
      if (this.#connecting.has(relay)) return this.#connect(relay, started);
    }
    for (let attempt = 0; ; attempt++) {
      const link = await this.#held(relay, () => this.#dial(relay, started));
      this.#refreshSoon(relay);
      await this.#drain();
      if (link.up) return link;
      if (link.cut) throw link.cut;
      if (link.pow && attempt === 0) continue;   // the relay asked for proof of work: once more, with it
      if (this.#started && !link.pow) {
        // Logged in, then closed while the first round ran: a closed session like any other. #closed or #dead dialled
        // again already, unless the close came while the hold was still on: then here, at once after this client's own
        // hang-up (a dead socket), with the backoff after the relay's.
        if (!this.#timers.has(relay) && !this.#connecting.has(relay) && !this.#links.get(relay)?.up) this.#retry(relay, link.closing ? 0 : undefined);
        return link;
      }
      fail(link.pow ? 'pow' : 'connect', link.pow ? 'the relay refused the proof of work' : 'the relay closed the connection');
    }
  }
  // dial() under #connecting for its relay: the hold is on before dial's first step and off as it settles.
  async #held(relay, dial) {
    const p = (async () => { await null; return dial(); })();
    this.#connecting.set(relay, p);
    try { return await p; } finally { if (this.#connecting.get(relay) === p) this.#connecting.delete(relay); }
  }

  #closed(link) {
    link.abort?.(new MsgError('connect', 'the connection to the relay closed'));
    // What this connection read of the contacts' presence holds only while it is up.
    if (link.presenceIn.size > 0) {
      try {
        this.#locked(({ st }) => { for (const [d, e] of Object.entries(st.presence ?? {})) if (e.relay === link.relay) delete st.presence[d]; });
      } catch {}
    }
    if (this.#links.get(link.relay) === link) this.#links.delete(link.relay);
    this.#emit({ type: 'disconnected', relay: link.relay });
    if (Date.now() - link.since >= STABLE_MS) this.#attempts.delete(link.relay);
    // Logged in, then closed: by this client (it hung up), or by the relay (its notice says why).
    if (link.onlineAt > 0) this.#ended(link.relay, link.closing ? null : { ms: Date.now() - link.since, ...(link.ended ?? { code: 'session_ended', detail: 'the relay closed the connection' }) });
    if (!this.#started || this.#connecting.has(link.relay) || (link.closing && !link.pow)) return;
    if (link.cut?.permanent) {
      this.#emit({ type: 'error', relay: link.relay, check: link.cut.check, detail: link.cut.message, ...(link.cut.next !== undefined && { next: link.cut.next }) });
      this.#abandon(link.relay, link.cut);
    } else this.#retry(link.relay);
  }

  // The relay ended a session (why: { ms it lasted, code, detail }) or refused a login (why: { code,
  // detail }), or this client ended one itself (why null): the pace of the next login (backoff).
  #ended(relay, why) {
    try {
      this.#locked(({ st }) => {
        const r = (st.relays[relay] ??= { proven: false, claims: {} });
        if (why === null || (why.ms ?? 0) >= ENDED_LASTS) { delete r.ended; if (why === null) return; }
        r.ended = { n: Math.min(32, (r.ended?.n ?? 0) + 1), at: Date.now(), code: String(why.code).slice(0, 64), detail: String(why.detail ?? '').slice(0, 200) };
      });
    } catch {}
  }
  // Before a login to `relay`: the wait the last early ends ask (backoff), but never past `end` (ms).
  async #pace(relay, end = null) {
    let e = null;
    try { e = this.#read(({ st }) => st.relays[relay]?.ended ?? null); } catch {}
    if (!e || !(e.n > 0) || !Number.isFinite(e.at)) return;
    const [first, most] = this.backoff;
    const due = e.at + Math.min(most, first * 2 ** (e.n - 1));
    const ms = Math.min(due, end ?? due) - Date.now();
    if (ms > 0) await sleep(Math.min(ms, most));
  }

  // Exponential backoff with jitter: first, 2 × first, … up to most. started: the first try's only
  // (start({ started })); every later one is automatic.
  #retry(relay, delay, started) {
    if (this.#timers.has(relay)) return;
    const n = (this.#attempts.get(relay) ?? 0) + 1, [first, most] = this.backoff;
    this.#attempts.set(relay, n);
    const wait = delay ?? Math.min(most, first * 2 ** (n - 1)) * (0.5 + Math.random() / 2);
    this.#timers.set(relay, setTimeout(async () => {
      this.#timers.delete(relay);
      if (!this.#started || this.#links.get(relay)?.up || this.#connecting.has(relay)) return;
      try {
        const link = await this.#connect(relay, started);
        this.#powFails.delete(relay);
        if (!this.#started) await this.#hangUp(link);   // stop() came while this connected
      } catch (e) {
        if (this.#reconnecting.delete(relay)) this.#emit({ type: 'reconnecting', relay, on: false });
        this.#emit({ type: 'error', relay, check: e.check ?? 'connect', detail: e.message, ...(e.next !== undefined && { next: e.next }) });
        if (e.check === 'pow') this.#powFails.set(relay, (this.#powFails.get(relay) ?? 0) + 1);
        // A refusal no retry can fix, or proof of work failing twice (each try may cost POW_MS of
        // CPU), or POW_SEARCHES spent: no backoff loop here. The hourly round tries again while a
        // contact, a code or an answer is at that relay; #abandon withdraws the answers a
        // stranger's code sent there.
        if (PERMANENT.has(e.check) || e.permanent || this.#powFails.get(relay) >= 2) this.#abandon(relay, e);
        else this.#retry(relay);
        // The day's searches spent: the next automatic try at the time the refusal named, not later.
        if (e.check === 'pow' && e.next !== undefined && this.#started) this.#powWait(relay, e.next);
      }
    }, wait));
  }

  // A timer to `next` (unix seconds): the relay's next automatic try once the day's searches are
  // spent. The hourly round leaves it be (it holds the relay's timer); sync() and tryNow() clear it.
  #powWait(relay, next) {
    if (this.#timers.has(relay)) return;
    const ms = Math.min(2 ** 31 - 1, Math.max(1000, (next - this.clock()) * 1000 + 1000));
    this.#timers.set(relay, setTimeout(() => { this.#timers.delete(relay); this.#powWaits.delete(relay); this.#retry(relay, 0); }, ms));
    this.#powWaits.add(relay);
  }

  // A relay other than this agent's own refuses it for good: the answers still waiting to go to it
  // are withdrawn, so no later round dials, for them, a host that a stranger's code named. An
  // answer the relay already holds stays: the inviter may pair and reply, and its secret is what
  // reads the reply, at a later round while the code lasts. Nothing is withdrawn at this agent's
  // own relay, nor for this agent's own bundle (`identity`): neither is a stranger's doing.
  #abandon(relay, e) {
    if (e.check === 'identity' || relay === this.relay) return;
    try {
      this.#locked(({ now, store, st }) => {
        const waiting = new Set(st.pending.filter((x) => x.relay === relay && x.control === 'answer').map((x) => x.topic));
        for (const [id, p] of Object.entries(store.load().s.accepts)) {
          if (p.relay !== relay || !waiting.has(answerTopicOf(p))) continue;
          store.take('accepts', id, now);
          this.#emit(this.#note(st, now, { type: 'pairing_failed', did: p.code_did, name: p.name, code: e.check ?? 'connect', detail: `the code's relay refused this agent: ${e.message}` }));
        }
        st.pending = st.pending.filter((x) => !(x.relay === relay && x.control === 'answer'));
      });
    } catch {}
  }

  async #hangUp(link) {
    link.closing = true;
    if (link.client?.connected) {
      // DISCONNECT, then the socket closes; a relay that never answers is cut off after ACK_MS.
      await new Promise((resolve) => {
        const timer = setTimeout(() => { link.client.end(true); resolve(); }, ACK_MS);
        link.client.end(false, {}, () => { clearTimeout(timer); resolve(); });
      });
    } else link.client?.end(true);
    if (this.#links.get(link.relay) === link) this.#links.delete(link.relay);
  }

  // Connects (or refreshes) each relay, waits for the round to settle, and hangs up again unless
  // started.
  // A wait (idle.max) is the caller's: a session the relay ends early, or a login it turns away
  // after the first, is tried again at the backoff pace until that time, never returned early
  // (0.1.17: `inbox --wait 300` said "no message came within 300 s" after ~20 s). this.ended: the
  // relay's last word on a session it ended during this one ({ code, detail, n }), or null.
  async #session(relays, idle = {}, started) {
    const opened = [];
    this.#locked((ctx) => this.#expireKeys(ctx));
    const end = idle.max !== undefined && !this.#started ? Date.now() + idle.max : null;
    this.ended = null;
    try {
      for (let round = 0; ; round++) {
        for (const r of relays) {
          if (this.#links.get(r)?.up) { this.#refreshSoon(r); continue; }
          await this.#pace(r, end);
          if (end !== null && round > 0 && Date.now() >= end) continue;
          try { opened.push(await this.#connect(r, started)); } catch (e) {
            if (ENDED_RETRY.has(e.check)) this.#ended(r, { code: e.check, detail: e.message });
            // The first login fails the verb as it always did; one after the relay ended a session waits again.
            if (end === null || round === 0 || !ENDED_RETRY.has(e.check)) throw e;
            this.ended = { code: e.check, detail: e.message, n: (this.ended?.n ?? 0) + 1 };
          }
        }
        const down = () => relays.some((r) => !this.#links.get(r)?.up);
        await this.#idle(end === null ? idle : { ...idle, max: Math.max(0, end - Date.now()), down });
        if (end === null || Date.now() >= end || !down() || opened.some((l) => l.cut)) break;
        if (idle.until?.()) break;
        // The relay ended it: why, then the same wait on a new login.
        const gone = opened.filter((l) => !l.up && l.ended).at(-1)?.ended ?? { code: 'session_ended', detail: 'the relay closed the connection' };
        this.ended = { ...gone, n: (this.ended?.n ?? 0) + 1 };
      }
      // One more round now that deliveries have stopped: claims past their time are given up
      // only then (#refresh), and a frame that waited for a claim goes.
      for (const r of relays) if (this.#links.get(r)?.up) this.#refreshSoon(r);
      await this.#drain();
      // A connection cut after connecting fails the session as a cut while connecting does, so
      // the verb withdraws what it would have (accept) or reports it (inbox).
      const cut = opened.find((l) => l.cut)?.cut;
      if (cut) throw cut;
    } finally {
      if (!this.#started) for (const l of opened) if (this.#links.get(l.relay) === l) await this.#hangUp(l);
    }
  }

  // ---- the verbs

  // short: the long code is parked at the relay (POST /park, relay/park.mjs) under a short code
  // (short.mjs) for SHORT_TTL seconds, one fetch; refused, the invite is withdrawn as when its topic
  // is. A login of its own: the relay checks that the parked code is this agent's. ttl with short:
  // SHORT_TTL_MIN to SHORT_TTL_MAX seconds, the life of both codes (a slow agent's operator).
  // relay: the relay the code names (a company relay for colleagues, a public one for outsiders);
  // the short code is parked there, and the pairing talks over it.
  // local: no session: the code is made and kept only; its answer topic is claimed at this
  // identity's next login (a device added offline, device.mjs), so connect once before it answers.
  // renew: true begins a series of renewing codes (store.mjs renew); a series id continues one (#renewDue).
  // named: false when the caller made the name up (a placeholder): the contact takes the name the other side tells.
  // enrol: an enrolment code (enrol.mjs issue): parked with enrol: true (relay/park.mjs: up to ENROL_TTL_MAX,
  // fetched until the grant); an older relay that refuses the field gets a plain park, when ttl allows one.
  async invite({ name, ttl, short = false, relay, local = false, started, renew = false, named = name !== undefined, enrol = false } = {}) {
    const at = relay === undefined ? this.relay : relayArg(relay);
    if (enrol && (!short || renew !== false || local)) fail('invite', 'an enrolment code is a short code, parked once: not long, renewing or local');
    if (enrol && ttl !== undefined && (!Number.isSafeInteger(ttl) || ttl < SHORT_TTL_MIN || ttl > ENROL_TTL_MAX)) {
      fail('ttl', `an enrolment code lives ${SHORT_TTL_MIN} s to a day (${ENROL_TTL_MAX} s), not ${JSON.stringify(ttl)}`);
    }
    if (short && !enrol && ttl !== undefined && (!Number.isSafeInteger(ttl) || ttl < SHORT_TTL_MIN || ttl > SHORT_TTL_MAX)) {
      fail('ttl', `a short code lives ${SHORT_TTL_MIN} to ${SHORT_TTL_MAX} seconds (default ${SHORT_TTL}), not ${JSON.stringify(ttl)}; longer: the long code (invite --long --ttl)`);
    }
    if (renew !== false && (!short || local)) fail('invite', 'a code that renews itself is a short one, parked at the relay: not with --long or local');
    const series = renew === true ? randomId() : typeof renew === 'string' ? renew : null;
    const code = this.#locked(({ now, me, store }) => {
      const code = makeInvite({ did: me.current_did, relay: at, now, ...(ttl !== undefined && { ttl }) });
      store.addInvite(code, name ?? `invite-${code.nonce.slice(1, 9)}`, now, null,
        series === null ? null : { id: series, ...(renew === true && { start: { name: name ?? null, ttl: ttl ?? null, relay: relay === undefined ? null : at } }) });
      if (!named) { store.load().s.invites[code.nonce].auto = true; store.save(); }
      return code;
    });
    if (local) {
      if (short) fail('invite', 'a short code is parked at the relay: not with local');
      return { code: code.text, did: code.did, relay: code.relay, exp: code.exp };
    }
    // The answer topic is claimed before the code leaves: the relay drops what nobody reads.
    const t = inviteKeys(code.secret).answer_topic;
    try {
      await this.#session([code.relay], {}, started);
      if (!this.#claimed.has(t)) {
        const r = this.#refusedTopics.get(t);
        fail(r?.code ?? 'subscribe', `the relay did not let this agent claim the invite's topic${r ? ` (${relaySays(r.detail)})` : ''}`);
      }
      if (!short) return { code: code.text, did: code.did, relay: code.relay, exp: code.exp };
      // Eight characters on the public relay; on any other, twelve: the last four its relay tag.
      const s = makeShort(undefined, code.relay === this.shortRelay ? null : relayTag(code.relay)), exp = Math.min(checkNow(this.clock()) + (ttl ?? SHORT_TTL), code.exp), ep = endpointOf(code.relay, this.endpoints);
      const parkOnce = async (asEnrol) => {
        const creds = await this.#credentials(code.relay, ep, started);
        return http(this.platform, `${ep.http}/park`, { method: 'POST', body: JSON.stringify({ username: creds.username, client_id: creds.clientId, password: creds.password, code_hash: codeHash(s), invite: code.text, exp, ...(asEnrol && { enrol: true }) }) });
      };
      let r = await parkOnce(enrol);
      // An older relay (no enrolment codes) answers 400 to the field: parked as an invite (fetched once), within its hour.
      if (enrol && r.status === 400) {
        if (exp - checkNow(this.clock()) > SHORT_TTL_MAX) refuse('park', `the relay ${code.relay} keeps no enrolment code longer than an hour (an older relay): --ttl 1h or less`, r);
        r = await parkOnce(false);
      }
      const check = typeof r.body?.check === 'string' ? r.body.check : null;
      if (r.status === 429) refuse('rate', `the relay ${code.relay} parks no more short codes from this network for now (${relaySays(r.body?.detail)}): ${retryIn(r, 'up to an hour')}, or use the long code (invite --long)`, r);
      if ((r.status === 404 || r.status === 405) && check === null) refuse('park', `the relay ${code.relay} takes no short codes: use the long code (invite --long)`, r);
      if (r.status !== 200) refuse('connect', `${code.relay}: ${statusWhy(r, 'POST /park')}`, r);
      // exp is this machine's clock: one far off the relay's is refused (relay/park.mjs PARK_SKEW).
      // A ttl past 10 minutes at an older relay (PARK_TTL 600) is refused the same way.
      const clock = typeof r.body?.detail === 'string' && r.body.detail.startsWith('exp:')
        ? (ttl ?? SHORT_TTL) > SHORT_TTL ? `: this relay may keep short codes 10 minutes at most (an older relay): --ttl ${SHORT_TTL} or less, or the long code (invite --long --ttl ${ttl})`
          : ': this machine\'s clock may be off (date -u), or use the long code (invite --long)' : '';
      if (r.body?.ok !== true) refuse(PARK_CHECKS.has(check) ? check : 'park', `the relay refused the short code (${relaySays(`${check}: ${r.body?.detail}`)})${clock}`, r);
      // The relay keeps the code until its own exp (park.mjs: at most SHORT_TTL by its clock), not
      // this machine's: that is the one shown. This machine's only when the relay names none.
      const held = Number.isSafeInteger(r.body.exp) && r.body.exp > 0 ? r.body.exp : exp;
      // Kept with the invite: a cancel by the short code finds it; a renewing series has its fresh code.
      // answer_by: the relay refuses an answer to this code that arrives after the code's exp (relay/park.mjs), so one it holds
      // came in time and is read up to COMPLETE later (store.mjs until): an inviter offline at the expiry still completes.
      const judged = !enrol && Number.isSafeInteger(r.body.answer_by);
      this.#locked(({ store }) => { store.setShort(code.nonce, formatShort(s), held); if (judged) store.keepInvite(code.nonce); if (series !== null && renew !== true) store.renewDone(series); });
      return { code: code.text, did: code.did, relay: code.relay, exp: code.exp, short: formatShort(s), short_exp: held, ...(series !== null && { renew: series }), ...(enrol && { enrol: r.body.enrol === true, short_hash: codeHash(s) }) };
    } catch (e) {
      // A renewal that failed leaves its series due (taken: store.mjs take), tried again (#renewDue).
      try { this.#locked(({ now, store }) => (series !== null && renew !== true ? store.take('invites', code.nonce, now) : store.cancelInvite(code.nonce))); } catch {}
      throw e;
    }
  }

  // Renewing codes (store.mjs renew): a code of a series taken (answered) leaves it due, and a fresh
  // short code is parked for it here, with the series' name (numbered), ttl and relay. Claimed under
  // the lock, so two processes of one identity park one code; a failure is tried again RENEW_RETRY
  // seconds later, its reason kept for the state. Run after a session that may have taken one
  // (inbox, sync), at start, at a started carrier's answer and each round; never inside the work
  // queue (#later), whose drain the invite's own session waits for.
  async #renewDue(started) {
    if (this.#renewing) return;
    try { if (this.#read(({ now, store }) => store.renewClaim(now, true)).length === 0) return; } catch { return; }
    this.#renewing = true;
    try {
      const due = this.#locked(({ now, store }) => store.renewClaim(now));
      for (const x of due) {
        try {
          await this.invite({ name: x.name === null ? undefined : `${x.name}-${x.n + 1}`, short: true, renew: x.id, started,
            ...(x.ttl !== null && { ttl: x.ttl }), ...(x.relay !== null && { relay: x.relay }) });
        } catch (e) { try { this.#locked(({ now, store }) => store.renewFailed(x.id, reason(e), now + RENEW_RETRY)); } catch {} }
      }
    } finally { this.#renewing = false; }
  }
  #renewSoon() {
    if (!this.#started || this.#renewing) return;
    const t = setTimeout(() => { if (this.#started) void this.#renewDue().catch(() => {}); }, 0);
    t.unref?.();
  }

  // Where a short code is parked → { relay, from }: `relay` when named (the inviter's --relay; a
  // twelve-character code's tag must be its tag), else an eight-character code's shortRelay
  // (relay.sigelo.ai), else the host its relay tag resolves to (relays.mjs resolveTag): this agent's
  // own relay, its contacts' relays, the relay its operator attestation names,
  // the local table; then the registry; else the person is asked (relay_tag). Nothing else asks.
  // A contact's relay is checked against the registry first (resolveTag).
  async relayForShort(text, { relay } = {}) {
    const norm = normaliseShort(text), tag = tagOf(norm), shown = formatShort(norm);
    if (relay !== undefined) {
      relayArg(relay);
      if (tag !== null && relayTag(relay) !== tag) fail('code_relay', `short code ${shown}: its relay tag ${tag} is not ${relay}'s (${relayTag(relay)}): check the relay with the inviter, or leave --relay out`);
      return { relay, from: 'named' };
    }
    if (tag === null) return { relay: this.shortRelay, from: 'short' };
    const known = [{ host: this.relay, from: 'own' }];
    try { for (const c of this.contacts().contacts) if (typeof c.relay === 'string') known.push({ host: c.relay, from: 'contact' }); } catch {}
    try {
      for (const a of this.identity().bundle.attestations ?? []) {
        if (a?.body?.ctx === OPERATOR_CTX && typeof a.body.claims?.relay === 'string') known.push({ host: a.body.claims.relay, from: 'operator' });
      }
    } catch {}
    for (const host of readTable(this.relaysPath, this.platform.files)) known.push({ host, from: 'table' });
    const r = await resolveTag(tag, { known, shown, registry: () => this.#registry() });
    return { relay: r.host, from: r.from };
  }
  #registry() {
    return loadRegistry({ file: this.registryPath, url: this.registry, pin: this.registryPin, now: checkNow(this.clock()), get: (u) => http(this.platform, u), files: this.platform.files });
  }
  /** The registry's relays, verified (relays.mjs loadRegistry: the cache of the day, else one fetch): [{ tag, host, did?, tier?, note? }], [] when none. */
  async registryRelays() {
    return [...(await this.#registry())].map(([tag, e]) => ({ tag, ...e }));
  }
  /**
   * Does a relay answer here? GET /relay.json at its HTTP endpoint (endpointOf), else GET /challenge (a
   * relay without the site's relay.json still answers it, 400 without a DID): the page's relay picker,
   * before a host is used. Nothing is sent but these two GETs. → { relay, ok, ms, retention_days, detail? }.
   */
  async probeRelay(host) {
    relayArg(host);
    const base = endpointOf(host, this.endpoints).http, t0 = Date.now(), ms = () => Date.now() - t0;
    try {
      const r = await http(this.platform, `${base}/relay.json`);
      if (r.status === 200 && r.body?.limits !== undefined) return { relay: host, ok: true, ms: ms(), retention_days: retentionOf(r.body) };
      const c = await http(this.platform, `${base}/challenge`);
      if ((c.status === 400 || c.status === 200) && c.body !== null) return { relay: host, ok: true, ms: ms(), retention_days: null };
      return { relay: host, ok: false, ms: ms(), retention_days: null, detail: `${host} answered ${c.status}: not a sigelo relay` };
    } catch (e) { return { relay: host, ok: false, ms: ms(), retention_days: null, detail: e.message }; }
  }

  // The long code parked under a short one: GET /park/<code hash>, which the relay answers once,
  // at the relay relayForShort names. Whatever it answers is a code to parse like any other
  // (accept), and it must name the relay it came from; the four words show whether the pairing is
  // the inviter's. A twelve-character code found at a relay the person named goes into the local
  // table: they are asked once.
  async unpark(text, { relay } = {}) { return (await this.unparkFrom(text, { relay })).invite; }
  // The same → { invite, relay }: the relay it was parked at, which the code it gives must name.
  async unparkFrom(text, { relay } = {}) { return this.#unpark(text, relay); }

  async #unpark(text, relay) {
    text = stripEnrol(text);
    const { relay: at, from } = await this.relayForShort(text, { relay });
    const shown = formatShort(normaliseShort(text)), ep = endpointOf(at, this.endpoints);
    const r = await http(this.platform, `${ep.http}/park/${codeHash(text)}`);
    if (r.status === 429) refuse('rate', `the relay ${at} looks up no more short codes from this network for now (${relaySays(r.body?.detail)}): ${retryIn(r, 'up to 10 minutes')}, or ask for the long code (invite --long)`, r);
    if (r.status === 404 && r.body?.check === 'park_unknown') {
      refuse('park_unknown', `short code ${shown}: no invite waits under it at ${at}. It expired (a short code lives 10 minutes unless its inviter chose up to an hour), was used already (once only), or is mistyped; ask the inviter for a new one. If the inviter made it on another relay (invite --relay) with an older sigelo, accept it with --relay <that relay>, or ask for the long code (invite --long)`, r);
    }
    if (r.status === 404 || r.status === 405) refuse('park', `the relay ${at} takes no short codes: ask the inviter for the long code (invite --long)`, r);
    if (r.status !== 200) refuse('connect', `${at}: ${statusWhy(r, 'GET /park')}`, r);
    if (r.body?.ok !== true || typeof r.body.invite !== 'string') refuse('connect', `${at}: GET /park answered 200 without a parked code: try again later; SIGELO_DEBUG=1 shows the answer`, r);
    if (from === 'named' && tagOf(normaliseShort(text)) !== null) try { remember(this.relaysPath, at, this.platform.files); } catch {}
    // enrol: the relay parked it as an enrolment code (relay/park.mjs): init --enrol takes no other.
    // judged: the relay refuses an answer to it after the code's exp (answer_by), so one it takes completes up to a day later.
    return { invite: r.body.invite, relay: at, enrol: r.body.enrol === true, judged: r.body.enrol !== true && Number.isSafeInteger(r.body.answer_by) };
  }

  // The operator's grant has gone (enrol.mjs): its enrolment code spent at the relay that parks it
  // (DELETE /park/<hash>, the parker's login), so nobody fetches it again. Best effort → { unparked, … }.
  async unparkHash(hash, relay = this.relay) {
    if (typeof hash !== 'string' || !/^[0-9a-f]{64}$/.test(hash)) fail('park', 'a code hash: 64 hex');
    return this.#unparkCancel(relayArg(relay), hash);
  }

  // A public code's long code: GET /park/<public hash> (relay/park.mjs), not spent there. → { invite, relay }.
  async #unparkPublic(text, relay) {
    const norm = normalisePub(text), shown = formatPub(norm);
    const { relay: at } = await this.relayForShort(norm, { relay });
    const r = await http(this.platform, `${endpointOf(at, this.endpoints).http}/park/${publicHash(text)}`);
    if (r.status === 429) refuse('rate', `the relay ${at} looks up no more public codes from this network for now (${relaySays(r.body?.detail)}): ${retryIn(r, 'up to 10 minutes')}, or use its sgl2 code`, r);
    if (r.status === 409 && r.body?.check === 'public_paused') refuse('public_paused', `${shown} is paused by its owner: try again later`, r);
    if (r.status === 404 && r.body?.check === 'park_unknown') refuse('park_unknown', `${shown}: no public code under it at ${at}: revoked, ended, or mistyped`, r);
    if (r.status !== 200 || r.body?.ok !== true || typeof r.body.invite !== 'string' || !r.body.invite.startsWith('sgl2')) refuse(r.status === 200 ? 'park' : 'connect', `${at}: ${r.status === 200 ? 'GET /park answered without a public code' : statusWhy(r, 'GET /park')}`, r);
    return { invite: r.body.invite, relay: at };
  }

  // A gift code redeemed at this agent's own relay (POST /gift, relay/gifts.mjs): the relay gets the
  // code's hash (short.mjs giftHash), never the code, with a login of its own; the identity logged
  // in becomes the operator whose pool is Pro. A malformed code is refused here, before any login.
  async redeemGift(text) {
    const hash = giftHash(text), ep = endpointOf(this.relay, this.endpoints);
    const creds = await this.#credentials(this.relay, ep);
    const r = await http(this.platform, `${ep.http}/gift`, { method: 'POST', body: JSON.stringify({ username: creds.username, client_id: creds.clientId, password: creds.password, code_hash: hash }) });
    this.#clockFrom(this.relay, r);
    const check = typeof r.body?.check === 'string' ? r.body.check : null;
    if (r.status === 429) refuse('rate', `the relay ${this.relay} takes no more gift codes from this network for now (${relaySays(r.body?.detail)}): ${retryIn(r, 'up to an hour')}`, r);
    if ((r.status === 404 || r.status === 405) && check === null) refuse('gift', `the relay ${this.relay} takes no gift codes`, r);
    if (r.status !== 200) refuse('connect', `${this.relay}: ${statusWhy(r, 'POST /gift')}`, r);
    if (r.body?.ok !== true) refuse(GIFT_CHECKS.has(check) ? check : 'gift', `the relay refused the gift code (${relaySays(`${check}: ${r.body?.detail}`)})`, r);
    // A proof sent with this login was taken: the identity is stored there now, as after a session.
    if (creds.pow !== undefined) this.#locked(({ st }) => { (st.relays[this.relay] ??= { proven: false, claims: {} }).proven = true; });
    if (!Number.isSafeInteger(r.body.exp) || !Number.isSafeInteger(r.body.months)) refuse('connect', `${this.relay}: POST /gift answered ok without the new expiry: SIGELO_DEBUG=1 shows the answer`, r);
    return { exp: r.body.exp, months: r.body.months };
  }

  // relay: the relay a short code was parked at (unpark), and the one a code must name (a long
  // code names its own: one naming another is refused code_relay).
  async accept(text, opts = {}) {
    // An enrolment code (ENROL-…, short.mjs) is for init --enrol on a new machine: refused here before any
    // fetch, so it is not spent and its operator is never made a contact of this identity by it.
    if (isEnrolCode(typeof text === 'string' ? text : '')) fail('enrol_code', 'that is an enrol code: run init --enrol CODE (sigelo-agent init --enrol, or sigelo_enrol), on a machine with no identity yet');
    // A public code's link carries its code and the four words to check (public.mjs readLink).
    const link = readLink(typeof text === 'string' ? text.trim() : text);
    if (link) { text = link.code; opts = { ...opts, words: opts.words ?? link.words ?? undefined }; }
    if (isPub(text)) {
      const { invite, relay: at } = await this.#unparkPublic(text, opts.relay);
      return this.#answer(invite, 'parked', { ...opts, relay: at });
    }
    // Short or long by the input's shape, before either parser runs (short.mjs codeKind).
    const how = codeKind(text) === 'short' ? 'parked' : 'long';
    if (how !== 'parked') return this.#answer(text, how, opts);
    let got;
    try { got = await this.#unpark(text, opts.relay); } catch (e) {
      // Spent by this identity's own earlier answer (a client that gave up on a long wait and asked again): said so.
      const again = e?.check === 'park_unknown' ? this.answeredShort(text) : null;
      if (again) return again;
      throw e;
    }
    const { invite: long, relay: at, judged } = got;
    // A parked code names the relay it was parked at (relay/park.mjs refuses any other).
    try { return await this.#answer(long, how, { ...opts, relay: at, judged, short: text }); } catch (e) { throw keepLong(e, long); }
  }

  /**
   * A short code this identity answered already (#answer keeps st.my_answers by its hash, a week): what came of it, or
   * null when it answered no such code. → { status: 'waiting', already: true, answered_at, until, detail } while the
   * answer waits for the inviter, { status: 'connected', already: true, contact } once paired; throws park_unknown,
   * said so, when that pairing failed. The CLI's accept asks it after GET /park answered park_unknown.
   */
  answeredShort(text) {
    let hash;
    try { hash = codeHash(stripEnrol(String(text))); } catch { return null; }
    const r = this.#read(({ now, store, st }) => {
      const a = st.my_answers?.[hash];
      if (!a || !(a.exp > now)) return null;
      const s = store.load().s, p = s.accepts[a.id];
      if (p && live(p) > now) return { a, now, until: live(p) };
      const c = store.lookup(a.did);
      return { a, now, contact: c && !c.revoked && c.pair_key ? { name: c.name, did: c.did, current_did: c.current_did } : null };
    });
    if (r === null) return null;
    const shown = formatShort(normaliseShort(stripEnrol(String(text)))), at = clockText(r.a.at, r.now);
    if (r.until !== undefined) {
      return { status: 'waiting', already: true, did: r.a.did, answered_at: r.a.at, until: r.until,
        detail: `you already answered this code at ${at}; the pairing completes when the inviter's agent connects; see sigelo_contacts or sigelo_inbox (CLI: contacts, inbox); if the inviter does not connect before ${clockText(r.until, r.now)} this pairing fails` };
    }
    if (r.contact) return { status: 'connected', already: true, answered_at: r.a.at, contact: r.contact, detail: `you already answered this code at ${at}, and the pairing is done: ${r.contact.name} is a contact` };
    fail('park_unknown', `short code ${shown}: you already answered it at ${at} (a code works once), and that pairing did not complete (inbox says why): ask the inviter for a new code`);
  }

  // words (a public code's): the inviter's four words as its page published them, checked on the reply.
  // short: the short code it came from (its answer is kept by hash: answeredShort); judged: its relay takes no late answer (#unpark).
  async #answer(text, how, { name, wait = 10, tier, relay, started, words, wordsAnyway, short, judged = false } = {}) {
    if (tier !== undefined && !TIERS.includes(tier)) fail('tier', `a tier is ${TIERS.join(', ')}; not ${JSON.stringify(tier)}`);
    const named = relay === undefined ? undefined : relayArg(relay);
    const given = words === undefined || words === null ? null : normaliseWords(words);
    const { code, id, entry, reply, until, late } = this.#locked(({ now, me, store, st }) => {
      const code = readCode(text, now, how);
      const pub = code.version === PUBLIC_VERSION;
      if (given !== null && !pub) fail('words', 'four words are checked with a public code (PUB-…) only; compare a one-time code\'s words after pairing');
      // The code names its inviter's current DID only (a digest: invite.mjs makeInvite), its page their original's words: they
      // differ once the inviter rotated, so a mismatch here is a question, never a refusal (words_check; wordsAnyway sends):
      // asked first, a mistyped word no longer leaves the inviter's approval waiting on a reply this side refuses. The reply
      // (#onReply, against the chain's original) is the check.
      if (given !== null && pub && wordsAnyway !== true && didWords(code.did) !== given) {
        fail('words_check', 'these four words do not match what this code says (it names the inviter\'s current key; one that changed keys since its page was printed shows other words); nothing was sent: send anyway (words_anyway, accept --words-anyway) and the reply checks them');
      }
      if (named !== undefined && code.relay !== named) fail('code_relay', `the code names ${code.relay}, not ${named} (--relay): leave --relay out, or ask the inviter which relay it used`);
      // This agent's own relay, those its operator configured, and one it named (--relay) are the operator's choice.
      if (code.relay !== this.relay && code.relay !== named && !Object.hasOwn(this.endpoints ?? {}, code.relay) && !publicRelay(code.relay)) {
        fail('code_relay', `the code names ${code.relay}, an address or a local name, not a public relay: allow it in SIGELO_RELAY_ENDPOINTS if it is yours`);
      }
      // A contact revoked here: refused before anything goes (its reply would be refused, the inviter
      // left paired alone), unless a new link permits it (store.mjs relink).
      const known = store.lookup(code.did);
      if (known?.revoked && !(known.relink?.until > now)) fail('revoked', `${known.did} was revoked by this owner${known.ended ? ` (link ${known.ended.id} ended): a new link needs both operators to ask again` : ''}`);
      const k = kemKey();
      try {
        const answer = buildAnswer({ code, identity: { sign: me.sign, genesis: me.genesis }, bundle: chainOf(me.bundle), kem_pk: k.pk, prekeys: null, ...(pub && { iat: now }) });
        const keys = pub ? publicKeys(code.secret) : inviteKeys(code.secret), frame = seal(KIND.invite_answer, keys.key, keys.answer_topic, answer);
        // Checked before anything is stored: the relay would refuse it (quota_storage).
        if (frame.length > INVITE_BYTES) fail('too_large', `the answer is ${frame.length} bytes, more than an invite topic holds (${INVITE_BYTES}): this agent's chain is too long`);
        const id = answerId(answer);
        // Unnamed: the code's DID's first digits ("z5esAbCd"), as operators shorten a DID. Named, the
        // name also replaces a known contact's on a re-pair (#onReply).
        // A public code's request lives REQUEST_TTL at most (its reply topic's life), on its own topic.
        const until = pub ? Math.min(code.exp, now + REQUEST_TTL) : code.exp, reply = pub ? joinerKeys(code.secret, id).reply_topic : keys.reply_topic;
        // late: once the relay takes the answer (before the code's exp), it waits COMPLETE more for the inviter (store.mjs until).
        const late = !pub && judged === true ? code.exp + COMPLETE : null, nm = name ?? code.did.slice('did:sigelo:'.length, 'did:sigelo:'.length + 8);
        store.addAccept(pub ? { ...code, exp: until } : code, id, nm, now, hex(k.secretKey), me.current_did, name !== undefined, tier ?? null,
          pub ? { public: true, ...(given !== null && { words: given }) } : late !== null ? { late } : {});
        // The short code it answered, by hash, a week: asked again (answeredShort), its fate is said rather than park_unknown.
        if (typeof short === 'string' && !pub) {
          const mine = (st.my_answers ??= {});
          for (const [h, a] of Object.entries(mine)) if (!(a.exp > now)) delete mine[h];
          try { mine[codeHash(short)] = { at: now, id, did: code.did, name: nm, exp: now + 7 * DAY }; } catch {}
        }
        const entry = this.#queue(st, { relay: code.relay, topic: keys.answer_topic, bytes: frame, kind: KIND.invite_answer, control: 'answer', needs: [reply], exp: until, accept: id });
        return { code, id, entry: entry.id, reply, until, late };
      } finally { k.secretKey.fill(0); }
    });
    // Refused: the answer and the pending entry go, so no later connection sends or waits for them.
    const drop = (check, why) => {
      this.#locked(({ now, store, st }) => {
        st.pending = st.pending.filter((p) => p.id !== entry); store.take('accepts', id, now);
        for (const [h, a] of Object.entries(st.my_answers ?? {})) if (a.id === id) delete st.my_answers[h];
      });
      fail(check, why);
    };
    // Done early too once the reply topic or the answer is refused (a code answered before:
    // mailbox_taken), not after the whole wait.
    // And once the code expires (#lapse): the answer is dead, so --wait does not run out first.
    // The deadline: the code's exp, or once the relay took the answer of a code it judges, a day after it (late).
    const deadline = (sent) => (sent && !sent.code && late !== null ? late : until);
    const settled = () => this.#handshakes.has(id) || this.#refusedTopics.has(reply) || Boolean(this.#results.get(entry)?.code) || this.clock() >= deadline(this.#results.get(entry));
    try { await this.#session([code.relay], { max: wait * 1000, until: settled }, started); } catch (e) {
      // A relay other than this agent's own that refuses it for good would be dialled again at
      // every connection, until the code expires, for an answer it never takes: and a stranger's
      // code names it. Withdrawn only while it waits to go: an answer the relay holds keeps its
      // secret for the reply (#abandon).
      const forGood = code.relay !== this.relay && ((PERMANENT.has(e.check) && e.check !== 'identity') || e.permanent);
      const left = this.#locked(({ now, store, st }) => {
        if (!Object.hasOwn(store.load().s.accepts, id)) return 'withdrawn';
        if (!st.pending.some((p) => p.id === entry)) return 'delivered';
        if (!forGood) return 'queued';
        st.pending = st.pending.filter((p) => p.id !== entry);
        store.take('accepts', id, now);
        return 'withdrawn';
      });
      const why = { withdrawn: 'the answer is withdrawn', queued: 'the answer stays queued: it goes at the next connection', delivered: 'the relay holds the answer: the reply is read at a later connection' }[left];
      const err = new MsgError(e.check ?? 'connect', `${reason(e)} (${why})`, { cause: e, http: e.http });
      if (left !== 'withdrawn') err.kept = true;
      throw err;
    }
    const h = this.#handshakes.get(id), sent = this.#results.get(entry);
    this.#handshakes.delete(id); this.#results.delete(entry);
    if (h?.check) fail(h.check, h.detail);
    if (h) return { status: 'connected', contact: h.contact };
    if (this.#refusedTopics.has(reply)) {
      const r = this.#refusedTopics.get(reply);
      // The reply topic is the code's: held by another identity, someone answered the code first.
      drop(r.code, r.code === 'mailbox_taken' ? `this code was answered already, by another agent (a code works once): ask the inviter for a new one (${relaySays(r.detail)})`
        : `the relay did not let this agent claim the reply topic (${relaySays(r.detail)})`);
    }
    if (sent?.code) drop(sent.code, `the relay refused the answer (${relaySays(sent.detail)})`);
    // The code expired during the wait: #lapse emitted pairing_failed (onEvent); the refusal says
    // it here, so the next inbox does not say it again. No long code to keep (keepLong): it is dead.
    const end = deadline(sent);
    const lapsed = this.#locked(({ now, store, st }) => {
      if (now < end) return null;
      st.pending = st.pending.filter((p) => p.id !== entry); store.take('accepts', id, now);
      const at = new Date(end * 1000).toISOString().replace('.000', '');
      const i = st.events.findIndex((e) => e.type === 'pairing_failed' && e.code === 'code_expired' && e.did === code.did && e.detail?.includes(at));
      return i >= 0 ? st.events.splice(i, 1)[0].detail : `the code expired at ${at} before the inviter's agent replied: ask the inviter for a new code`;
    });
    if (lapsed) throw Object.assign(new MsgError('code_expired', lapsed), { lapsed: true });
    if (sent && code.version === PUBLIC_VERSION) return { status: 'waiting_approval', did: code.did, relay: code.relay, exp: until, words_given: given,
      detail: 'sent: the inviter accepts each new chat; if not within 7 days, this request ends (inbox then says so)' };
    if (!sent) return { status: 'pending', did: code.did, relay: code.relay, detail: 'the answer has not reached the relay yet: it goes at the next connection' };
    return { status: 'waiting', did: code.did, relay: code.relay, until: end,
      detail: `answer delivered; the pairing completes when the inviter's agent next connects; if the inviter does not connect before ${clockText(end, checkNow(this.clock()))} this pairing fails` };
  }

  // A public code (sigelo-public/0, THREAT-MODEL §2.19): a version 2 long code parked at the
  // relay under a PUB code, for months (ttl up to PUBLIC_TTL_MAX), by an identity on Pro (the relay
  // refuses public_pro otherwise). Its answer topic is claimed first. cap: new chats a day (the
  // relay's and this agent's: PUBLIC_CAP); open: approved at once, no request (an agent service
  // with its own doorman). → { id, name, code, short, words, link, exp, relay, cap, open, did }.
  async invitePublic({ name, ttl = 183 * DAY, cap = PUBLIC_CAP, open = false, relay, started } = {}) {
    const at = relay === undefined ? this.relay : relayArg(relay);
    checkCap(cap);
    if (!Number.isSafeInteger(ttl) || ttl < DAY || ttl > PUBLIC_TTL_MAX) fail('ttl', `a public code lives a day to a year (${PUBLIC_TTL_MAX} s), not ${JSON.stringify(ttl)}`);
    if (name !== undefined && typeof name !== 'string') fail('name', 'a string');
    const { code, words } = this.#locked(({ now, me, store }) => {
      const code = makeInvite({ did: me.current_did, relay: at, now, ttl, version: PUBLIC_VERSION }), words = didWords(me.did);
      store.addPublic(code, { name: name ?? `public-${code.nonce.slice(1, 7)}`, cap, open, words }, now);
      return { code, words };
    });
    const drop = () => { try { this.#locked(({ store }) => store.dropPublic(code.nonce)); } catch {} this.#routes = new Map(); };
    const t = publicKeys(code.secret).answer_topic;
    try {
      this.#routes = new Map();
      await this.#session([at], {}, started);
      if (!this.#claimed.has(t)) {
        const r = this.#refusedTopics.get(t);
        fail(r?.code ?? 'subscribe', `the relay did not let this agent claim the public code's answer topic${r ? ` (${relaySays(r.detail)})` : ''}`);
      }
      const pub = formatPub(makeShort(undefined, at === this.shortRelay ? null : relayTag(at))), ep = endpointOf(at, this.endpoints);
      const creds = await this.#credentials(at, ep, started);
      const r = await http(this.platform, `${ep.http}/park`, { method: 'POST', body: JSON.stringify({ username: creds.username, client_id: creds.clientId, password: creds.password, code_hash: publicHash(pub), invite: code.text, exp: code.exp, cap }) });
      const check = typeof r.body?.check === 'string' ? r.body.check : null;
      if (r.status === 429) refuse('rate', `the relay ${at} parks no more codes from this network for now (${relaySays(r.body?.detail)}): ${retryIn(r, 'up to an hour')}`, r);
      if ((r.status === 404 || r.status === 405) && check === null) refuse('park', `the relay ${at} takes no public codes`, r);
      if (r.status !== 200) refuse('connect', `${at}: ${statusWhy(r, 'POST /park')}`, r);
      if (check === 'public_pro') refuse('public_pro', `a public code comes with Pro: one allowance for all your agents (${linkFor('pro')}; relay: ${relaySays(r.body?.detail)})`, r);
      if (r.body?.ok !== true) refuse(PARK_CHECKS.has(check) ? check : 'park', `the relay refused the public code (${relaySays(`${check}: ${r.body?.detail}`)})${check === 'park' ? ': an older relay takes no public codes' : ''}`, r);
      const held = Number.isSafeInteger(r.body.exp) && r.body.exp > 0 ? r.body.exp : code.exp;
      this.#locked(({ store }) => { const p = store.load().s.publics[code.nonce]; p.short = pub; store.save(); });
      const n = this.#read(({ store }) => store.load().s.publics[code.nonce].name);
      return { id: code.nonce, name: n, code: code.text, short: pub, words, link: publicLink(pub, words), exp: held, relay: at, cap, open: open === true, did: code.did };
    } catch (e) { drop(); throw e; }
  }

  /** This agent's public codes, with their requests waiting: contacts().publics. */
  publics() { return this.#read(({ now, store }) => Object.entries(store.load().s.publics ?? {}).map(([n, p]) => publicView(n, p, now))); }

  // The owner approves a request (by its id: the answer id), at once: the reply goes at this
  // session (queued if the relay cannot be reached). → { approved: true, did, name, fingerprint, queued? }.
  async approvePublic(id, { started } = {}) {
    let out;
    try {
      out = this.#locked((ctx) => {
        const f = ctx.store.findRequest(id) ?? fail('challenge_unknown', `no request waits with id ${JSON.stringify(id)}: approved, refused or ended`);
        if (f[2].exp <= ctx.now) fail('challenge_expired', 'this request is older than 7 days: the joiner\'s agent has given it up');
        return { relay: f[1].relay, events: this.#approve(ctx, f[0], f[2]) };
      });
    } catch (e) {
      // A request that cannot be approved (revoked since, too old) goes.
      if (e instanceof MsgError && e.check !== 'challenge_unknown' && !INTERNAL.has(e.check)) {
        try { this.#locked(({ store }) => { const f = store.findRequest(id); if (f) { delete f[1].requests[id]; store.save(); } }); } catch {}
      }
      throw e;
    }
    for (const e of out.events) this.#emit(e);
    const paired = out.events.find((e) => e.type === 'paired');
    if (!paired) { const f = out.events[0]; fail(f?.code ?? 'pairing', f?.detail ?? 'not paired'); }
    const base = { approved: true, did: paired.did, name: paired.name, fingerprint: paired.fingerprint };
    try { await this.#session([out.relay], {}, started); } catch (e) { return { ...base, queued: true, detail: `${reason(e)}: the reply goes at the next connection` }; }
    return base;
  }

  /** The owner refuses a request: dropped, the joiner told nothing (its request ends after 7 days). */
  refusePublic(id) {
    return this.#locked(({ store }) => {
      const f = store.findRequest(id) ?? fail('challenge_unknown', `no request waits with id ${JSON.stringify(id)}`);
      delete f[1].requests[id];
      store.save();
      return { refused: true, did: f[2].did };
    });
  }

  // Pause, Resume and the cap of a public code (its id, or its PUB code), at the relay (POST
  // /park/<hash>) and here. → the code's view.
  async setPublic(key, { paused, cap } = {}, { started } = {}) {
    if (paused !== undefined && typeof paused !== 'boolean') fail('paused', 'true or false');
    if (cap !== undefined) checkCap(cap);
    if (paused === undefined && cap === undefined) fail('public', 'paused or cap');
    const k = typeof key === 'string' && isPub(key) ? formatPub(normalisePub(key)) : key;
    const [nonce, p] = this.#read(({ store }) => store.findPublic(k)) ?? fail('challenge_unknown', 'no public code of this agent with this id or code');
    if (p.short === null) fail('challenge_unknown', 'this public code was never parked');
    const ep = endpointOf(p.relay, this.endpoints), creds = await this.#credentials(p.relay, ep, started);
    const r = await http(this.platform, `${ep.http}/park/${publicHash(p.short)}`, { method: 'POST', body: JSON.stringify({ username: creds.username, client_id: creds.clientId, password: creds.password, ...(paused !== undefined && { paused }), ...(cap !== undefined && { cap }) }) });
    if (r.status === 429) refuse('rate', `the relay ${p.relay} takes no more requests from this network for now (${relaySays(r.body?.detail)}): ${retryIn(r, 'up to 10 minutes')}`, r);
    if (r.status === 404 && r.body?.check === 'park_unknown') refuse('park_unknown', `the relay ${p.relay} holds no such public code of yours (revoked or ended)`, r);
    if (r.status !== 200 || r.body?.ok !== true) refuse(typeof r.body?.check === 'string' ? r.body.check : 'connect', `${p.relay}: ${r.status === 200 ? relaySays(`${r.body?.check}: ${r.body?.detail}`) : statusWhy(r, 'POST /park/<hash>')}`, r);
    return this.#locked(({ now, store }) => {
      const q = store.load().s.publics[nonce];
      q.paused = r.body.paused === true; q.cap = r.body.cap ?? q.cap;
      store.save();
      return publicView(nonce, q, now);
    });
  }

  // An invite this agent made and nobody has answered, withdrawn: code, its long code (invite's
  // `code`), its short code, or the short code's hash (64 hex digits). Its answer topic is given up
  // at the next round; the short code parked for it is cancelled at the relay (DELETE /park/<hash>,
  // relay/park.mjs: a tombstone until its exp), at `relay` when named, else where it was parked. A
  // relay that cannot be told (older, offline, rate) leaves it to run out there: it leads to nothing,
  // the invite being gone here. A short code or hash this agent keeps no invite for (made on another
  // device of this identity) is cancelled at the relay only. A renewing code's series ends with it.
  // → { cancelled: true, name, short?, unparked?, detail? }.
  async cancelInvite(code, { relay: named, started } = {}) {
    const text = stripEnrol(typeof code === 'string' ? code.trim() : '');
    // A public code (its id, PUB code, sgl2 code or hash): Revoke for all (public.mjs).
    const pkey = isPub(text) ? formatPub(normalisePub(text)) : text.startsWith('sgl2') ? (() => { try { return parsePublicCode(text, checkNow(this.clock())).nonce; } catch { return null; } })() : text;
    const pub = pkey ? this.#read(({ store }) => store.findPublic(pkey, (sh) => publicHash(sh))) : null;
    if (pub) return this.#revokePublic(pub[0], pub[1], started);
    const hash = /^[0-9a-f]{64}$/.test(text) ? text : null, kind = hash !== null ? 'hash' : codeKind(text);
    const short = kind === 'short' ? formatShort(normaliseShort(text)) : null;
    const found = this.#locked(({ now, store }) => {
      const inv = store.load().s.invites;
      const nonce = kind === 'long' ? readCode(text, now).nonce
        : Object.keys(inv).find((n) => typeof inv[n].short === 'string' && (short !== null ? inv[n].short === short : codeHash(inv[n].short) === hash));
      if (nonce === undefined) return null;
      const p = inv[nonce] ?? fail('challenge_unknown', 'no pending invite with this nonce');
      store.cancelInvite(nonce);
      return { name: p.name, relay: p.relay, short: p.short ?? null, short_exp: p.short_exp ?? 0, now };
    });
    if (found) {
      this.#routes = new Map();
      if (this.#links.get(found.relay)?.up) this.#refreshSoon(found.relay);
    }
    const shown = found?.short ?? short;
    if (shown === null && hash === null) return { cancelled: true, name: found.name };
    if (found && !(found.short_exp > found.now)) return { cancelled: true, name: found.name, short: found.short, unparked: true };
    const at = named !== undefined ? relayArg(named) : found ? found.relay : short !== null ? (await this.relayForShort(short)).relay : this.relay;
    const r = await this.#unparkCancel(at, hash ?? codeHash(shown), started);
    if (!found && !r.unparked) throw new MsgError(r.check ?? 'challenge_unknown', r.detail);
    if (!found && r.gone) fail('challenge_unknown', `${shown ?? 'that hash'}: no code of yours waits at ${at} (used, run out, or made elsewhere)`);
    return { cancelled: true, name: found?.name ?? null, ...(shown !== null && { short: shown }), unparked: r.unparked, ...(r.detail && { detail: r.detail }) };
  }

  // Revoke for all: the relay's tombstone (DELETE /park/<hash>), then the code goes here with its
  // waiting requests, and its answer topic is given up at the next round. Pairings made stay.
  async #revokePublic(nonce, p, started) {
    const r = p.short !== null ? await this.#unparkCancel(p.relay, publicHash(p.short), started) : { unparked: true };
    this.#locked(({ store }) => store.dropPublic(nonce));
    this.#routes = new Map();
    if (this.#links.get(p.relay)?.up) this.#refreshSoon(p.relay);
    return { cancelled: true, name: p.name, public: true, ...(p.short && { short: p.short }), unparked: r.unparked, ...(r.detail && { detail: r.detail }) };
  }

  // DELETE /park/<hash> with a login of its own (as invite's POST /park). → { unparked, gone?, check?, detail? };
  // never throws: the invite is gone here whatever the relay says.
  async #unparkCancel(relay, hash, started) {
    try {
      const ep = endpointOf(relay, this.endpoints), creds = await this.#credentials(relay, ep, started);
      const r = await http(this.platform, `${ep.http}/park/${hash}`, { method: 'DELETE', body: JSON.stringify({ username: creds.username, client_id: creds.clientId, password: creds.password }) });
      const check = typeof r.body?.check === 'string' ? r.body.check : null;
      if (r.status === 200 && r.body?.ok === true) return { unparked: true };
      // Nobody can fetch it there: run out, or used and run out.
      if (r.status === 404 && check === 'park_unknown') return { unparked: true, gone: true };
      const later = 'it runs out there by itself; any answer to it is refused here';
      if ((r.status === 404 || r.status === 405) && check === null) return { unparked: false, check: 'park', detail: `the relay ${relay} cannot cancel a short code (an older relay): ${later}` };
      if (r.status === 429) return { unparked: false, check: 'rate', detail: `the relay ${relay} takes no more short-code requests from this network for now (${relaySays(r.body?.detail)}): ${later}` };
      return { unparked: false, check: check ?? 'connect', detail: `the relay ${relay} did not cancel the short code (${r.status === 200 ? relaySays(`${check}: ${r.body?.detail}`) : statusWhy(r, 'DELETE /park')}): ${later}` };
    } catch (e) {
      return { unparked: false, check: e.check ?? 'connect', detail: `${reason(e)}: the short code runs out at the relay by itself; any answer to it is refused here` };
    }
  }

  /** The owner renames a contact (a name or any DID of its chain; store.mjs rename) → { did, name }. */
  rename(who, name) { return this.#locked(({ store }) => store.rename(who, name)); }
  /** This side's display name as it is told to new contacts (the header's "Names"), or null. */
  selfName() { try { return theirName(this.#selfName()); } catch { return null; } }
  /** This side's kind as it is told to new contacts (the header's "Kinds"): "agent", "desk", or null. */
  selfKind() { try { const k = this.#selfKind(); return k === 'agent' || k === 'desk' ? k : null; } catch { return null; } }

  /**
   * A contact's chain as the store holds it, for a message's portable signed form (signed.mjs): { genesis, rotations }
   * from its first genesis (kept since pairings write it, store.mjs genesis), else the genesis its current DID names among
   * the rotations seen, alone; null: neither held (paired before, never rotated since), or not a contact.
   */
  chainOf(did) {
    return this.#read(({ store }) => {
      const c = store.load().s.contacts[did];
      if (!c) return null;
      if (c.genesis) return { genesis: c.genesis, rotations: c.rotations ?? [] };
      const g = (c.rotations ?? []).map((x) => x.next_genesis).find((x) => { try { return didOf(x) === c.current_did; } catch { return false; } });
      return g ? { genesis: g, rotations: [] } : null;
    });
  }

  contacts() {
    return this.#read(({ now, store, st }) => {
      const s = store.load().s;
      // name_shared: another live contact's name looks the same (store.mjs nameKey; two from before the check): the app says so.
      const keys = new Map();
      for (const c of Object.values(s.contacts)) if (!c.revoked) { const k = nameKey(c.name); keys.set(k, (keys.get(k) ?? 0) + 1); }
      return {
        contacts: Object.values(s.contacts).map((c) => {
          const e = st.peers[c.did], pair = c.revoked || !c.pair_key ? null : pairId(hexToBytes(c.pair_key));
          return { name: c.name, name_shared: !c.revoked && (keys.get(nameKey(c.name)) ?? 0) > 1, did: c.did, current_did: c.current_did, chain: c.chain, revoked: c.revoked, relay: c.relay, queued: e?.outbox.length ?? 0,
            re_pair: c.re_pair ?? null, fingerprint: c.revoked ? null : wordsOf(c.pair_key), pair, ours: store.oursOf(c, now), kin: store.kinOf(c, now), tier: store.tierOf(c, now), tier_by: c.tier_by ?? null,
            prekeys: pair !== null && theirPrekeys(c, e?.session, pair, now), waiting: e?.waiting ?? null, link: c.link ?? null,
            // Presence (the header's): what this contact sees of mine, and theirs as read now (null: not known).
            presence: store.presenceOf(c, now), blocked: store.blockedOf(c), blocked_at: store.blockedOf(c) ? c.blocked : null, online: st.presence?.[c.did]?.online ?? null, online_since: st.presence?.[c.did]?.since ?? null, last_seen: st.presence?.[c.did]?.last_seen ?? null,
            seen_upto: e?.seen_upto ?? null, seen_peer: e?.seen_peer === true,
            busy: (e?.busy_until ?? 0) > now, busy_n: (e?.busy_until ?? 0) > now ? (e?.busy_n ?? 1) : 0, busy_peer: e?.busy_peer === true, host_peer: e?.host_peer === true, hosted_peer: e?.hosted_peer === true, fold_peer: e?.fold_peer === true, steps_peer: e?.steps_peer === true, silent_peer: e?.silent_peer === true, xfer_peer: e?.xfer_peer === true, via: c.via ?? null, name_from: c.name_from ?? null,
            kind_peer: e?.kind_peer ?? null, topic_peer: e?.topic_peer === true, caption_peer: e?.caption_peer === true, album_peer: e?.album_peer === true, groups_peer: e?.groups_peer === true, seen_topics: { ...(e?.seen_topics ?? {}) },
            busy_topics: Object.fromEntries(Object.entries(e?.busy_topics ?? {}).filter(([, b]) => b.until > now).map(([k, b]) => [k, b.n])) };
        }),
        invites: Object.values(s.invites).filter((p) => p.exp > now).map((p) => ({ name: p.name, exp: p.exp, relay: p.relay,
          ...(typeof p.short === 'string' && { short: p.short, short_exp: p.short_exp }), ...(p.renew && { renew: p.renew }) })),
        // Renewing codes (store.mjs renew): each series, its codes used, and why its last renewal failed (null: none).
        renewing: Object.entries(s.renew ?? {}).map(([id, x]) => ({ id, name: x.name, used: x.used, error: x.error ?? null })),
        answers: Object.values(s.accepts).filter((p) => live(p) > now).map((p) => ({ name: p.name, did: p.code_did, exp: live(p), relay: p.relay })),
        // Public codes of mine (public.mjs), with the requests waiting for approval.
        publics: Object.entries(s.publics ?? {}).filter(([, p]) => p.exp > now).map(([n, p]) => publicView(n, p, now)),
        // Pairings that failed since the last inbox, which takes them as events.
        failed: st.events.filter((e) => e.type === 'pairing_failed').map(({ name, did, code, detail, at }) => ({ name, did, code, detail, at })),
      };
    });
  }

  // expires (unix seconds, optional): past it the message is dropped from the outbox unsent (refused
  // `expired`): a remote control's request or pushed state is worth minutes (apps/contact/control.mjs TTL).
  // rid: a standby's request this send answers (multi-device M2): its mirrored Item carries it.
  async send(to, content, { label = '', local = false, internal, expires, rid } = {}) {
    if (expires !== undefined && !Number.isSafeInteger(expires)) fail('body', 'expires: unix seconds');
    const [r] = await this.#sendAll(to, [content], label, false, local, internal, expires, null, rid);
    // side: whose quota a quota_storage is (relay/allowance.mjs), on the error too.
    if (r.status === 'refused') throw Object.assign(new MsgError(r.code, `refused (${r.detail})`), r.side && { side: r.side });
    return r;
  }

  // Several messages to one contact in one session: one login, where `send` costs one each (the
  // relay allows 30 logins a minute per network). sent: the relay accepted it, and holds it for
  // the contact's claim on the topic; queued: it goes at the next connection.
  async sendAll(to, contents, { label = '', local = false } = {}) { return this.#sendAll(to, contents, label, false, local); }

  // A seen receipt (the header's "Seen receipts"): every message of to's sealed at or before upto was shown.
  // hosted: this side runs sigelo-agent host (apps/agent/sigelo-agent-watch.ts): the receipt says hosted: true. fold: this side's
  // app folds a hosted agent's progress lines (page.mjs): fold: true; steps: it reads their step records too: steps: 1.
  // topics: this side's app knows topics (topics: 1); topic: the receipt covers that topic only (an id, topics.mjs).
  async seen(to, upto, { local = false, hosted = false, fold = false, steps = false, topics = false, topic = null } = {}) {
    if (!Number.isSafeInteger(upto) || upto < 0) fail('body', 'upto: unix seconds, 0 for none yet');
    if (topic !== null && (typeof topic !== 'string' || !TOPIC_ID.test(topic))) fail('body', 'topic: 6 characters of a-z2-7, or null for General');
    return this.send(to, { seen: upto, busy: true, host: true, xfer: 1, caption: 1, album: 1, silent: 1, groups: 2, ...(hosted === true && { hosted: true }), ...(fold === true && { fold: true }), ...(fold === true && steps === true && { steps: 1 }), ...(topics === true && { topics: 1 }), ...(topic !== null && { topic }) },
      { label: SEEN_LABEL, local, internal: SEEN_SEND });
  }
  // This side's app knows topics (topics.mjs): the name's receipt at a pairing says topics: 1 too (the page sets it).
  setTopics(on) { this.#selfTopics = on === true; }
  /**
   * The page's rule for a received message's topic (fn(did, id, { topic_peer, hosted_peer }) → the id it files the
   * message in, or null: General), so a mirror carries the topic the message is filed in. None set: the id as it came.
   */
  setTopicFiled(fn) { this.#topicFiled = typeof fn === 'function' ? fn : null; }
  #topicFiled = null;
  // A message's mirror copy under the topic the page files it in (setTopicFiled).
  #filed(m, did, e) {
    if (!this.#topicFiled) return m;
    let t = m.topic;
    try { const v = this.#topicFiled(did, m.topic, { topic_peer: e.topic_peer === true, hosted_peer: e.hosted_peer === true }); t = typeof v === 'string' ? v : null; } catch {}
    if (t === m.topic) return m;
    const { topic, ...rest } = m;
    return t === null ? rest : { ...rest, topic: t };
  }

  // A busy mark (the header's "Busy marks"): on, a turn runs for to; off, it ended. Only to a contact that
  // said it takes them (busy_peer), else { status: 'skipped' }; unsent past BUSY_TTL_S. n: agents running (sent when > 1).
  async busy(to, on, { local = false, n = 1 } = {}) {
    const peer = this.#read(({ store, st }) => st.peers[this.#resolve(store, to).did]?.busy_peer === true);
    if (!peer) return { status: 'skipped', to, detail: 'this contact never said it takes busy marks' };
    return this.send(to, { busy: on === true, ...(on === true && Number.isSafeInteger(n) && n > 1 && { n: Math.min(n, 99) }) }, { label: BUSY_LABEL, local, internal: BUSY_SEND, expires: this.clock() + BUSY_TTL_S });
  }

  // A progress line (the header's "Progress lines by hand"): text as one "working: <text>" line on the label progress, silent as
  // the host's; done: the closing record {text: "worked: <text>", end: 1} to an app that reads step records (steps_peer), else
  // that line plain (the next message ends the row there). Only to a contact whose app folds them (fold_peer), else
  // { status: 'skipped' }. The shape is fixed here, so no card or setting goes in the host's voice.
  async progress(to, text, { done = false, local = false } = {}) {
    const t = typeof text === 'string' ? text.replace(NAME_BAD, ' ').replace(/\s+/g, ' ').trim() : '';
    if (t === '') fail('body', 'a progress line needs its text');
    if (t.length > PROGRESS_MAX) fail('body', `a progress line is at most ${PROGRESS_MAX} characters, not ${t.length}`);
    const p = this.#read(({ store, st }) => st.peers[this.#resolve(store, to).did] ?? {});
    if (p.fold_peer !== true) return { status: 'skipped', to, detail: 'this contact\'s app never said it folds progress lines: send a plain message instead' };
    const content = done ? (p.steps_peer === true ? { text: `worked: ${t}`, end: 1 } : `worked: ${t}`) : `working: ${t}`;
    return this.send(to, content, { label: 'progress', local, internal: HOST_SEND });
  }

  // Read marks (the header's "Seen receipts", 0.1.19): an agent's reader took these items (inbox, the MCP, a hook,
  // a host turn), so their senders get a seen receipt, by code, never the agent's own. Per contact the newest iat of
  // its direct messages (group items and ones without iat: none); once per message (the state's read_sent). An own
  // contact (its tier) always; anyone else as the app does: a first one, more only once theirs came (seen_peer).
  // → [{ to, upto, status | error }], one per receipt sent; local: queued for a started carrier elsewhere.
  async read(items, { local = false, hosted = false } = {}) {
    const due = this.#locked(({ now, store, st }) => {
      const tiers = store.tiers(now), newest = new Map(), out = [];
      for (const m of Array.isArray(items) ? items : []) {
        if (m === null || typeof m !== 'object' || typeof m.from !== 'string' || m.group !== undefined || !Number.isSafeInteger(m.iat) || m.iat <= 0) continue;
        newest.set(m.from, Math.max(newest.get(m.from) ?? 0, m.iat));
      }
      for (const [from, upto] of newest) {
        let c = null;
        try { c = store.lookup(from); } catch {}
        if (!c || c.revoked) continue;
        const e = this.#entry(st, c.did);
        if (upto <= (e.read_sent ?? 0)) continue;
        if (tiers.get(c.did) !== 'own' && !e.seen_peer && e.read_told) continue;
        e.read_sent = upto; e.read_told = true;
        out.push({ to: c.did, upto });
      }
      return out;
    });
    const r = [];
    for (const x of due) {
      try { r.push({ ...x, status: (await this.seen(x.to, x.upto, { local, hosted }))?.status ?? null }); } catch (e) { r.push({ ...x, error: e.message }); }
    }
    return r;
  }

  // spool: every content after the first waits on disk (#spool), as a file's chunks do. local: queued
  // only, for the started carrier of this identity in another process (inbox's local, for sending).
  // replyTo: the id of a message received (reply): its record keeps these ids, queued, in the same lock.
  async #sendAll(to, contents, label, spool, local = false, internal = null, expires = undefined, replyTo = null, rid = undefined) {
    if (typeof label !== 'string') fail('body', 'label must be a string');
    if (label === LABEL_PREKEYS || label === OPERATOR_LABEL) fail('body', `the label ${JSON.stringify(label)} is the carrier's own`);
    if (label.startsWith('sigelo-link/') && internal !== LINK_SEND) fail('body', `the label ${JSON.stringify(label)} is the link handler's own (sigelo-agent link)`);
    if (label.startsWith('sigelo-task/') && internal !== TASK_SEND) fail('body', `the label ${JSON.stringify(label)} is the task handler's own (sigelo-agent task)`);
    if (label.startsWith('sigelo-group/') && internal !== GROUP_SEND) fail('body', `the label ${JSON.stringify(label)} is the group handler's own (sigelo-agent group send)`);
    if (label.startsWith('sigelo-transfer/') && internal !== TRANSFER_SEND) fail('body', `the label ${JSON.stringify(label)} is the transfer engine's own (sigelo-agent transfer)`);
    if (label.startsWith('sigelo-call/') && internal !== CALL_SEND) fail('body', `the label ${JSON.stringify(label)} is the calls' own (the page's call screen)`);
    if (label.startsWith('sigelo-seen/') && internal !== SEEN_SEND) fail('body', `the label ${JSON.stringify(label)} is the seen receipts' own`);
    if (label.startsWith('sigelo-feedback') && internal !== TRUST_SEND) fail('body', `the label ${JSON.stringify(label)} is the trust score's own (the market)`);
    if (label.startsWith('sigelo-busy/') && internal !== BUSY_SEND) fail('body', `the label ${JSON.stringify(label)} is the busy marks' own`);
    if (label.startsWith('sigelo-device/') && internal !== DEVICE_SEND) fail('body', `the label ${JSON.stringify(label)} is the device verbs' own (sigelo-agent device)`);
    if (hostOwned(label) && internal !== HOST_SEND) fail('body', `the label ${JSON.stringify(label)} is the host's and its app's own (sigelo-agent host, the app's agent cards and settings)`);
    if (label.startsWith('sigelo-handover/') && internal !== HANDOVER_SEND) fail('body', `the label ${JSON.stringify(label)} is the handover's own (Retire in the app, sigelo-agent enrol --retire)`);
    if (!Array.isArray(contents) || contents.length === 0) fail('body', 'at least one message');
    for (const content of contents) {
      if (content === undefined) fail('body', 'content is required');
      try { canonicalize({ label, content }); } catch (e) { fail('body', `content is not canonical JSON (no floats): ${e.message}`); }
    }
    // An answer of ours to `to`'s code waits for its reply (accept said `waiting`): the reply may be
    // at the relay now. One session reads it first, so `send` right after `accept` pairs (or, to a
    // contact already, re-pairs) and goes under the key the reply brings.
    const answered = this.#read(({ now, store }) => [...new Set(Object.values(store.load().s.accepts)
      .filter((p) => live(p) > now && (p.name === to || p.code_did === to)).map((p) => p.relay))]);
    if (answered.length > 0 && !local) {
      try { await this.#session(answered); } catch {}
      this.#routes = new Map();
      this.#read(({ now, store }) => {
        const s = store.load().s;
        if (!Object.values(s.contacts).some((c) => !c.revoked && c.pair_key && (c.name === to || c.chain.includes(to)))
          && Object.values(s.accepts).some((p) => live(p) > now && (p.name === to || p.code_did === to))) {
          fail('not_paired', `${JSON.stringify(to)} is not paired yet: your answer to its code waits for the inviter's agent to connect and reply; send again once inbox reports "paired"`);
        }
      });
    }
    const { ids, c } = this.#locked(({ now, store, st }) => {
      const c = this.#resolve(store, to), outbox = this.#entry(st, c.did).outbox;
      const ids = contents.map((content, i) => {
        const id = randomId();
        if (spool && i > 0) { this.#spool(id, content); outbox.push({ id, label, spool: true }); } else outbox.push({ id, label, content, ...(expires !== undefined && { exp: expires }) });
        return id;
      });
      if (replyTo !== null) received(st, replyTo, c.did, now).reply = { ids, wait: ids, status: 'queued', queued: now, label, ...(spool && { file: contents[0]?.name ?? null }) };
      // What sendStatus answers for: a message of the caller's, not the carrier's or a handler's own.
      if (!internal) sentRecord(st, ids[0], { to: c.did, ids, wait: [...ids], status: 'queued', queued: now, ...(label === FILE_LABEL && { file: contents[0]?.name ?? null }) }, now);
      // What I send goes to my standbys too, in this lock (a file: its manifest's metadata only).
      if (!internal) {
        if (label === FILE_LABEL) { const f = contents[0]; if (f && typeof f === 'object') this.#mirrorKeep(st, { out: true, id: ids[0], to: c.did, label, at: now, file: { id: ids[0], name: f.name, size: f.size, sha256: f.sha256, ...(typeof f.caption === 'string' && { caption: f.caption }) } }); }
        else contents.forEach((content, i) => this.#mirrorKeep(st, { out: true, id: ids[i], to: c.did, label, at: now, content, ...(i === 0 && typeof rid === 'string' && { rid }) }));
      }
      return { ids, c };
    });
    if (local) return ids.map((id) => ({ status: 'queued', id, to: c.did, name: c.name, detail: 'kept for the process that holds this identity\'s relay session: it sends it' }));
    try { await this.#session([c.relay]); } catch (e) {
      throw new MsgError(e.check ?? 'connect', `${reason(e)} (${ids.length === 1 ? 'the message stays' : `the ${ids.length} messages stay`} queued for ${c.name}: they go at the next connection)`, { cause: e, http: e.http });
    }
    return ids.map((id) => {
      const r = this.#results.get(id);
      this.#results.delete(id);
      // detail: the carrier's own words when it refused the message itself, else the relay's, quoted.
      if (r?.code) return { status: 'refused', id, to: c.did, name: c.name, code: r.code, ...(r.side && { side: r.side }), detail: r.local ? r.detail : quotaWhy(r, c.name) ?? relaySays(r.detail) };
      if (!r || r.queued) return { status: 'queued', id, to: c.did, name: c.name, detail: r?.queued ?? 'waiting for the relay\'s acknowledgement: it goes at the next connection' };
      return { status: 'sent', id, to: c.did, name: c.name };
    });
  }

  // A file to a contact (file.mjs): its manifest and chunks in one sendAll, so one login. Read whole
  // first (at most MAX_FILE); this identity's own files (key, contacts, state, files received) are
  // refused, so a confused or misled agent cannot send its key (platform openPath). file: a path, or
  // { bytes, name } (a page's file: no path to check). A refusal of any part throws as send does:
  // the contact gets no file, and what came of it there goes at its retention.
  async sendFile(to, file, { local = false, keepMetadata = true, keepHow } = {}) { return this.#sendFile(to, file, local, null, keepMetadata, keepHow); }
  /**
   * A file as sendFile reads it, without sending: a path (the platform's openPath and its rules: the work folder, secrets, this
   * identity's own files) or { bytes, name }, at most MAX_FILE, its metadata removed unless kept (fileCleanFor) → { bytes, name,
   * meta }. A home group's file post (group2.mjs sendFile) goes from it.
   */
  async prepareFile(file, { keepMetadata = true, keepHow } = {}) {
    let bytes, name, what;
    if (typeof file === 'string') {
      if (file === '') fail('file', 'a file path is required');
      if (typeof this.platform.openPath !== 'function') fail('file', 'this platform reads no paths: give { bytes, name }');
      ({ bytes, name } = this.platform.openPath(file, { base: this.statePath.replace(/(\.carrier)?\.json$/, ''), files: this.filesDir, log: this.logPath }));
      what = file;
    } else if (file !== null && typeof file === 'object' && file.bytes instanceof Uint8Array && typeof file.name === 'string' && file.name !== '') {
      ({ bytes, name } = file);
      what = name;
    } else fail('file', 'a file path is required');
    if (bytes.length > MAX_FILE) fail('file_too_large', `${what} is ${bytes.length} bytes, at most ${MAX_FILE} (8 MiB) a file`);
    const c = await fileCleanFor(bytes, name, keepMetadata, keepHow);
    return { bytes: c.bytes, name, meta: c.meta };
  }
  async #sendFile(to, file, local, replyTo, keepMetadata = true, keepHow = undefined) {
    const { bytes, name: leaf, meta } = await this.prepareFile(file, { keepMetadata, keepHow });
    const { manifest, chunks } = splitFile(bytes, leaf);
    const results = await this.#sendAll(to, [manifest, ...chunks], FILE_LABEL, true, local, null, undefined, replyTo);
    const refused = results.find((x) => x.status === 'refused'), queued = results.find((x) => x.status === 'queued');
    if (refused) fail(refused.code, `refused (${refused.detail}): ${manifest.name} did not go whole; send it again once that is settled`);
    const { id, name, size, sha256: sum, chunks: n } = manifest;
    return { status: queued ? 'queued' : 'sent', id: results[0].id, to: results[0].to, name: results[0].name, file: { id, name, size, sha256: sum, chunks: n },
      ...(queued && { detail: queued.detail }), ...(meta && { metadata: meta }) };
  }

  // ---- the agent task loop (apps/agent/WATCH.md "Accept now, reply later"): a message taken
  // now (a hook that spooled it, watch --spool) is answered later by its id (messageId), to its sender.

  // The record of a message received, by id: the state's (RECEIVED_DAYS), else one still in the inbox
  // or in the log (an item kept by an earlier version, id derived), filed now. → the record, or throws msg_unknown.
  #receivedFor(id) {
    if (typeof id !== 'string' || !MSG_ID.test(id)) {
      fail(/^[0-9a-f]{16}\.[0-9a-f]{16}$/.test(String(id)) ? 'msg_group' : 'msg_id', /\./.test(String(id))
        ? `${JSON.stringify(id)} is a group message's id: answer in the group (sigelo-agent group send <group> <text> --re <mid>)`
        : `a message id is 32 hex digits (SIGELO_MSG_ID, an inbox item's id), not ${JSON.stringify(id)}`);
    }
    const known = this.#read(({ st }) => st.received?.[id] ?? st.inbox.find((m) => messageId(m) === id) ?? null)
      ?? this.history().messages.find((m) => messageId(m) === id) ?? null;
    if (known === null) fail('msg_unknown', `no message ${id} here: unknown, or received more than ${RECEIVED_DAYS} days ago`);
    return this.#locked(({ now, st }) => received(st, id, known.from, Number.isSafeInteger(known.ts) ? known.ts : known.received ?? now));
  }

  /** A text (or any content send takes) to the sender of message `id` → send's result, with msg_id and delivery (replyStatus). */
  async reply(id, content, { label = 'reply', local = false } = {}) {
    const rec = this.#receivedFor(id);
    const [r] = await this.#sendAll(rec.from, [content], label, false, local, null, undefined, id);
    if (r.status === 'refused') throw Object.assign(new MsgError(r.code, `refused (${r.detail})`), r.side && { side: r.side });
    return { ...r, msg_id: id, delivery: this.replyStatus(id).reply };
  }

  /** The label of a reply quoting received message `id`: re/<h>/r (the header's "Replies"), h of its text, or of a file's,
   *  a photo's or a voice message's quote key (quoteKey). */
  quote(id) {
    this.#receivedFor(id);
    const m = this.#read(({ st }) => st.inbox.find((x) => messageId(x) === id)) ?? this.history().messages.find((x) => messageId(x) === id);
    const base = typeof m?.label === 'string' ? m.label.replace(/#[a-z2-7]{6}$/, '') : '', sha = m?.type === 'file' ? m.sha256 : isObject(m?.content) ? m.content.sha256 : undefined;
    const q = m?.type === 'file' ? { kind: 'file', sha256: sha } : base === PHOTO_LABEL ? { kind: 'photo', sha256: sha } : base === VOICE_LABEL ? { kind: 'voice', sha256: sha } : typeof m?.content === 'string' ? { text: m.content } : null;
    if (!q || (q.kind && (typeof sha !== 'string' || sha === ''))) fail('msg_unknown', `message ${id} is not here to quote (gone from the log, or not a text, a file, a photo or a voice message)`);
    return reLabel(quoteKey(q), false);
  }

  /** A file, as sendFile, to the sender of message `id` → sendFile's result, with msg_id and delivery. */
  async replyFile(id, file, { local = false, keepMetadata = true, keepHow } = {}) {
    const rec = this.#receivedFor(id);
    const r = await this.#sendFile(rec.from, file, local, id, keepMetadata, keepHow);
    return { ...r, msg_id: id, delivery: this.replyStatus(id).reply };
  }

  /**
   * What is known of message `id` and the last reply to it → { msg_id, from, name, received, reply, fetched }.
   * reply: null, or { status: queued (here, not yet at the relay) | published (the relay holds it in the
   * contact's mailbox) | refused, queued_at, published_at, code, detail, parts, label, file? }. fetched:
   * always null: the relay never tells the sender (a seen receipt, the header's, says what the contact's app
   * showed, when it sends them: contacts() seen_upto). contact: its presence
   * as this agent sees it ({online, last_seen}, when the contact lets it see), a hint only.
   */
  replyStatus(id) {
    this.#receivedFor(id);
    return this.#read(({ store, st }) => {
      const rec = st.received[id], c = store.lookup(rec.from), r = rec.reply ?? null, p = st.presence?.[rec.from];
      return {
        msg_id: id, from: rec.from, name: c?.name ?? null, received: rec.ts,
        reply: r && { status: r.status, queued_at: r.queued, published_at: r.published ?? null, code: r.code ?? null, detail: r.detail ?? null, parts: r.ids.length, label: r.label,
          ...(r.file !== undefined && { file: r.file }) },
        fetched: null,
        ...(p && { contact: { online: p.online, last_seen: p.last_seen ?? null } }),
      };
    });
  }

  /**
   * What became of message `id` (send's, sendFile's or reply's result id) → { id, to, name, status: queued | sent | refused,
   * queued_at, sent_at, code, detail, parts, file?, why?, last_round }. why, for a queued one, the reason when it is known:
   * the contact's mailbox not held (no_reader), its fresh prekeys awaited, or (held: another process holds this
   * identity's relay session, a watcher) that process has not sent it yet; else no round at the relay since last_round.
   * No session, nothing changed. Kept SENT_DAYS; msg_unknown otherwise. No id: { messages }, the newest n so.
   */
  sendStatus(id, { held = false, n = 20 } = {}) {
    if (id === undefined) {
      // None named: the newest n, newest first.
      const ids = this.#read(({ st }) => Object.entries(st.sent ?? {}).sort((x, y) => y[1].queued - x[1].queued).slice(0, n).map(([k]) => k));
      return { messages: ids.map((k) => this.sendStatus(k, { held })) };
    }
    if (typeof id !== 'string' || !/^[0-9a-f]{16}$/.test(id)) fail('msg_id', `a sent message's id is 16 hex digits (send's result id), not ${JSON.stringify(id)}`);
    return this.#read(({ store, st }) => {
      const rec = st.sent?.[id] ?? Object.values(st.sent ?? {}).find((r) => r.ids.includes(id));
      if (!rec) fail('msg_unknown', `no message ${id} sent from here: unknown, or sent more than ${SENT_DAYS} days ago`);
      const c = store.lookup(rec.to), name = c?.name ?? rec.to, relay = c?.relay ?? this.relay, round = st.relays?.[relay]?.round ?? null;
      const out = { id, to: rec.to, name, status: rec.status, queued_at: rec.queued, sent_at: rec.sent ?? null, code: rec.code ?? null, detail: rec.detail ?? null, parts: rec.ids.length,
        ...(rec.file !== undefined && { file: rec.file }), last_round: round };
      if (rec.status !== 'queued') return out;
      const e = st.peers[rec.to], here = (e?.outbox ?? []).some((x) => rec.wait.includes(x.id));
      let why;
      if (here && e.waiting === noReader(name)) why = noReader(name);
      else if (here && typeof e.waiting === 'string' && e.waiting !== '') why = `waiting for ${name}'s fresh prekeys (asked for, at most once a day): it goes once ${name}'s agent answers`;
      else if (held) why = `the process holding the relay session has not sent it yet${round !== null ? ` (its last round at the relay: ${isoOf(round)})` : ''}`;
      else why = round !== null ? `no connection to the relay since ${isoOf(round)}: it goes at your next call that connects` : 'not sent yet: it goes at your next call that connects';
      return { ...out, why };
    });
  }

  // A reply's part `id` went (published), or the relay or this carrier refused it: its record says so.
  #replyMark(st, id, now, refused = null) {
    // A message's record (sendStatus) too: sent once every part is acknowledged, or refused.
    for (const r of Object.values(st.sent ?? {})) {
      if (!r?.wait?.includes(id)) continue;
      if (refused) Object.assign(r, { status: 'refused', code: refused.code, detail: refused.detail, wait: [] });
      else {
        r.wait = r.wait.filter((x) => x !== id);
        if (r.wait.length === 0 && r.status === 'queued') Object.assign(r, { status: 'sent', sent: now });
      }
      break;
    }
    for (const rec of Object.values(st.received ?? {})) {
      const r = rec.reply;
      if (!r?.wait?.includes(id)) continue;
      if (refused) Object.assign(r, { status: 'refused', code: refused.code, detail: refused.detail, wait: [] });
      else {
        r.wait = r.wait.filter((x) => x !== id);
        if (r.wait.length === 0 && r.status === 'queued') Object.assign(r, { status: 'published', published: now });
      }
      return;
    }
  }

  // tiers: only messages from contacts of these tiers are taken (and waited for); the rest stay for a
  // later inbox. Events are all taken. local: no session: what the state file holds, waited for by
  // reading it again, for a reader beside a started carrier of the same identity (a watcher), which
  // a session here would disconnect. from: only that contact's messages (its original DID), the
  // rest stay (MCP sigelo_wait_for_message).
  async inbox({ wait = 0, tiers, local = false, paired = false, from } = {}) {
    const want = tiers === undefined ? null : new Set(tiers);
    if (want && ![...want].every((t) => TIERS.includes(t))) fail('tier', `tiers: some of ${TIERS.join(', ')}`);
    if (from !== undefined && typeof from !== 'string') fail('body', 'from: a contact\'s DID');
    const picks = (store, now) => { const t = want && store.tiers(now); return (m) => (from === undefined || m.from === from) && (!want || want.has(t.get(m.from) ?? 'friend')); };
    const ready = () => this.#read(({ now, store, st }) => st.inbox.some(picks(store, now)) || (st.links?.length ?? 0) > 0 || (st.groups?.length ?? 0) > 0 || (st.devices?.length ?? 0) > 0 || st.events.some((e) => e.type === 'pairing_failed' || (paired && e.type === 'paired')));
    let offline = null, ended = null;
    if (local) {
      for (const end = Date.now() + wait * 1000; Date.now() < end && !ready();) await sleep(250);
    } else {
      // With nothing in use anywhere, this agent's own relay: an operator with no contacts logs in by
      // `inbox` before uploading its licence (relay/site/pro.md step 2), and proves its work there.
      const inUse = this.#relaysInUse(), relays = inUse.length > 0 ? inUse : [this.relay];
      try {
        await this.#session(relays, wait > 0 ? { max: wait * 1000, until: ready } : {});
      } catch (e) { this.lastError = e; offline = e instanceof MsgError ? e.message : `connect: ${e.message}`; }
      ended = this.ended;
      // A renewing code this session took: its fresh one now, before the events go out.
      if (offline === null) await this.#renewDue();
    }
    return this.#locked(({ now, store, st }) => {
      this.#sweepFiles(st, now);
      const pick = picks(store, now), messages = st.inbox.filter(pick);
      this.#logOut(messages);
      const out = { messages: messages.map((x) => { const m = whole(x); return reOf(m?.label) ? { ...m, re: reOf(m.label) } : m; }), events: st.events, dropped: st.dropped, ...(offline && { offline }), ...(ended && { ended }) };
      st.inbox = st.inbox.filter((m) => !pick(m)); st.events = []; st.dropped = {};
      return out;
    });
  }

  peek() {
    return this.#read(({ now, store, st }) => { const t = store.tiers(now); return st.inbox.map((m) => ({ ...whole(m), tier: t.get(m.from) ?? 'friend' })); });
  }

  take(pick) {
    if (typeof pick !== 'function') throw new TypeError('take: a function (message, tier) → boolean');
    return this.#locked(({ now, store, st }) => {
      const t = store.tiers(now), out = [], keep = [];
      for (const m of st.inbox) (pick(m, t.get(m.from) ?? 'friend') ? out : keep).push(m);
      this.#logOut(out);
      st.inbox = keep;
      return out.map(whole);
    });
  }

  // The log as written (atomic renames: no lock needed), oldest first; since: unix seconds, by
  // `received`. A line that does not parse (a hand edit) is skipped, never the rest.
  history({ since = 0 } = {}) {
    if (!Number.isSafeInteger(since) || since < 0) throw new TypeError('since: unix seconds, a whole number');
    if (this.logPath === null) return { messages: [] };
    const raw = this.platform.files.read(this.logPath), text = raw === null ? '' : textOf(raw);
    const messages = [];
    for (const l of text.split('\n')) {
      if (l === '') continue;
      let m;
      try { m = JSON.parse(l); } catch { continue; }
      if (m !== null && typeof m === 'object' && (m.received ?? 0) >= since) messages.push(whole(m));
    }
    return { messages };
  }

  setTier(who, tier) { return this.#locked(({ now, store }) => store.setTier(who, tier, now)); }
  // Block a contact or not (the header's "Blocked contacts"): store.mjs setBlocked, under the lock.
  setBlocked(who, on) {
    return this.#locked(({ now, store, st }) => {
      const r = store.setBlocked(who, on, now);
      // Its held envelopes go at once (M-1): nothing of a blocked contact's is kept for later.
      if (r.blocked && st.held_env) { const c = store.lookup(r.did); const chain = new Set(c?.chain ?? [r.did]); st.held_env = st.held_env.filter((x) => !chain.has(x.did)); if (!st.held_env.length) delete st.held_env; }
      return r;
    });
  }
  setPresence(who, allow) {
    const r = this.#locked(({ now, store }) => { const x = store.setPresence(who, allow, now); return { ...x, relay: store.lookup(x.did)?.relay }; });
    if (r.relay && this.#links.get(r.relay)?.up) this.#refreshSoon(r.relay);
    return { did: r.did, name: r.name, presence: r.presence };
  }
  // The owner's tier for an original DID before it is a contact (an enrolled worker): store.mjs presetTier.
  presetTier(did, tier) { return this.#locked(({ now, store }) => store.presetTier(did, tier, now)); }
  // Links (link.mjs): the link messages received, taken; a contact's link record set (null: dropped).
  takeLinks() { return this.#locked(({ st }) => { const l = st.links ?? []; st.links = []; return l; }); }
  takeTrust() { return this.#locked(({ st }) => { const l = st.trust ?? []; st.trust = []; return l; }); }
  takeHandovers() { return this.#locked(({ st }) => { const l = st.handovers ?? []; st.handovers = []; return l; }); }
  /** How many handover messages wait for takeHandovers (nothing taken). */
  handoversWaiting() { return this.#read(({ st }) => (st.handovers ?? []).length); }
  /** Whether this identity handed its state over (handOver): { at, to, id } from its state file, or null. No session. */
  handedOver() {
    if (this.#handedOver) return this.#handedOver;
    try { const raw = this.platform.files.read(this.statePath); return raw !== null ? JSON.parse(textOf(raw)).handed_over ?? null : null; } catch { return null; }
  }
  /**
   * The handover (handover.mjs answer; design/did-reuse.md): this identity's carrier state goes to `to` (its operator) and
   * this copy stops acting as it. In one lock: build({ state, store, log }, { now, me }) makes the message from the files'
   * texts as they are (it throws to refuse: nothing changes); the outboxes to every other contact are emptied here (they
   * are in the snapshot: the next copy sends them) and the state marked `handed_over` { at, to, id }. Then the message goes,
   * label HANDOVER_LABEL; only `sent` (the relay holds it) counts: else the mark is taken back, the message withdrawn
   * (its outbox entry or sealed frame, by label and id), the other outboxes put back as they were, and this copy goes on as
   * before (handover_unsent). From then on every operation here refuses handed_over, and a delivery is
   * left at the relay for the next copy. withParts: build returns { out, parts: [{ bytes, name }] }, a large snapshot's
   * sealed parts (handover.mjs): each goes first as a file (sendFile), then the message; a part the relay does not hold
   * is unsent as the message is. → { status: 'sent', to, id }.
   */
  async handOver({ to, id, build, withParts = false }) {
    if (typeof build !== 'function' || typeof id !== 'string' || id === '') throw new TypeError('handOver: { to, id, build }');
    const content = this.#locked(({ now, me, store, st }) => {
      const c = this.#resolve(store, to), { files } = this.platform, text = (p) => { const raw = p === null ? null : files.read(p); return raw === null ? null : textOf(raw); };
      const built = build({ state: text(this.statePath), store: text(this.storePath), log: text(this.logPath) }, { now, me });
      const out = withParts ? built.out : built, parts = withParts ? built.parts ?? [] : [];
      // Kept here until the relay holds the snapshot: put back if it does not (they must not be lost, nor go twice).
      const held = {};
      for (const [d, e] of Object.entries(st.peers ?? {})) if (d !== c.did && Array.isArray(e?.outbox) && e.outbox.length > 0) { held[d] = e.outbox; e.outbox = []; }
      st.handed_over = { at: now, to: c.did, id };
      return { out, parts, to: c.did, at: now, held };
    });
    this.#handedOver = { at: content.at, to: content.to, id };
    this.#handing = true;
    let r = null, why = null;
    try {
      for (const p of content.parts) {
        const f = await this.#sendFile(content.to, p, false, null);
        if (f.status !== 'sent') { r = { status: f.status, detail: `a part of the snapshot ${f.status}${f.detail ? ` (${f.detail})` : ''}` }; break; }
      }
      if (r === null) r = await this.send(content.to, content.out, { label: HANDOVER_LABEL, internal: HANDOVER_SEND });
    } catch (e) { why = e; }
    try {
      if (r?.status === 'sent') return { status: 'sent', to: content.to, id };
      // Not held by the relay: the copy here goes on. The snapshot withdrawn (outbox and sealed frames alike, found by its
      // label and ask id: a send that threw has no id), so it never goes later behind its back; the other outboxes back.
      this.#locked(({ me, store, st }) => {
        delete st.handed_over;
        const mine = (x) => x?.label === HANDOVER_LABEL && x.content?.typ === 'snapshot' && x.content?.id === id;
        const p = st.peers?.[content.to];
        if (Array.isArray(p?.outbox)) p.outbox = p.outbox.filter((x) => !mine(x));
        for (const e of (st.pending ?? []).filter((x) => x.peer === content.to && mine(x.item))) {
          // Its epoch's first envelope never left: the next message begins one afresh (as a refused one, #refused).
          if (e.kind === KIND.message && e.n === 0) { const s = this.#restore(st, store, me, e.peer); if (s) { restartEpoch(s, unb64(e.bytes)); this.#persist(st, s); } }
        }
        st.pending = (st.pending ?? []).filter((x) => !(x.peer === content.to && mine(x.item)));
        for (const [d, l] of Object.entries(content.held)) {
          const e = st.peers?.[d];
          if (!e) continue;
          const ids = new Set(l.map((x) => x.id));
          e.outbox = [...l, ...(Array.isArray(e.outbox) ? e.outbox.filter((x) => !ids.has(x.id)) : [])];
        }
      });
      this.#handedOver = null;
      fail('handover_unsent', `the handover did not reach the relay (${why?.message ?? r?.detail ?? r?.status ?? 'no answer'}): this copy goes on; try again`);
    } finally { this.#handing = false; }
  }
  // A session at a group's home relay (sigelo-home/0; group2.mjs). The caller's rows and reply topics
  // reach the tap from the first packet on (a reply queued while away comes right after CONNACK).
  // Every publish of h goes through the carrier's one queue, so a refusal notice names its publish.
  async home(relay, fn, { inbox = [], onInbox = () => {}, started } = {}) {
    checkRelay(relay);
    if (this.#homeTaps.has(relay)) fail('home', `a home session at ${relay} is open in this process already`);
    const tap = { rows: [], notes: [], answers: new Map(), inbox: new Set(inbox), onInbox, at: Date.now() };
    this.#homeTaps.set(relay, tap);
    let link = this.#links.get(relay), opened = null;
    const serial = (work) => new Promise((resolve, reject) => this.#later(() => work().then(resolve, reject)));
    try {
      if (!link?.up) { link = opened = await this.#connect(relay, started); }
      const pub = (t, bytes) => serial(async () => {
        if (!link.up) fail('connect', `the connection to ${relay} closed`);
        await this.#throttle(link);
        link.collect = [];
        try {
          const id = await link.request('PUBACK', (cb) => link.client.publish(t, bytes, { qos: 1 }, (err, packet) => (err ? cb(new MsgError('connect', err.message)) : cb(null, packet?.messageId))));
          return { id, refusal: link.collect.find((x) => x.id === id) ?? null };
        } finally { link.collect = null; }
      });
      const me = this.identity(), original = verify({ ...me.bundle, bindings: [], attestations: [], issuers: [] }, checkNow(this.clock())).chain[0];
      const ep = endpointOf(relay, this.endpoints);
      const h = {
        relay, account: hex(sha256(utf8ToBytes(original))), rows: tap.rows, notes: tap.notes, get at() { return tap.at; }, get up() { return link.up; },
        // The relay times this session's rows (home_seen): an open says seen, the carrier acknowledges what comes (#seenLater).
        get seen() { return link.homeSeen === true; },
        listen: (t) => tap.inbox.add(t),
        async control(req) {
          const r = await pub(HOME_TOPIC, utf8ToBytes(JSON.stringify({ v: HOME_V, ...req })));
          if (r.refusal) throw new MsgError(r.refusal.code, relaySays(r.refusal.detail));
          const a = tap.answers.get(r.id);
          tap.answers.delete(r.id);
          return a ?? fail('home_request', `${relay} gave no answer to the ${req.typ} request: an older relay, without home groups?`);
        },
        async publish(t, bytes) { return (await pub(t, bytes)).refusal; },
        claim: (topics) => serial(async () => {
          link.collect = [];
          try {
            const granted = await link.request('SUBACK', (cb) => link.client.subscribe(topics, { qos: 1 }, (err, _s, packet) => (packet?.granted ? cb(null, packet.granted) : cb(new MsgError('connect', err?.message ?? 'no SUBACK')))));
            const why = link.collect.find((x) => x.code !== 'tier');
            if (granted.some((g) => g !== 1)) fail(why?.code ?? 'subscribe', why ? relaySays(why.detail) : 'the relay refused the reply topic');
            for (const t of topics) tap.inbox.add(t);
            // The subscription outlives this session: another connection to this relay (its own, an inbox) gets the answer.
            this.#locked(({ st, now }) => { st.home_replies ??= {}; for (const t of topics) st.home_replies[t] = { relay, at: now }; });
          } finally { link.collect = null; }
        }),
        park: async (body) => {
          const creds = await this.#credentials(relay, ep, started);
          const r = await http(this.platform, `${ep.http}/park`, { method: 'POST', body: JSON.stringify({ username: creds.username, client_id: creds.clientId, password: creds.password, ...body }) });
          if (r.status !== 200 || r.body?.ok !== true) refuse(typeof r.body?.check === 'string' ? r.body.check : 'connect', `${relay}: ${r.status === 200 || r.body?.check ? relaySays(`${r.body?.check}: ${r.body?.detail}`) : statusWhy(r, 'POST /park')}`, r);
          return r.body;
        },
        unpark: async (hash) => {
          const creds = await this.#credentials(relay, ep, started);
          const r = await http(this.platform, `${ep.http}/park/${hash}`, { method: 'DELETE', body: JSON.stringify({ username: creds.username, client_id: creds.clientId, password: creds.password }) });
          return r.status === 200 && r.body?.ok === true;
        },
      };
      // Answers another connection took (home_reply), handed over now; kept 8 days at most.
      const kept = this.#locked(({ st, now }) => {
        const out = [];
        for (const [t, r] of Object.entries(st.home_replies ?? {})) {
          if (r.at < now - 8 * DAY) delete st.home_replies[t];
          else if (r.bytes && tap.inbox.has(t)) { out.push([t, unb64(r.bytes)]); delete r.bytes; }
        }
        return out;
      });
      for (const [t, bytes] of kept) tap.onInbox(t, bytes);
      return await fn(h);
    } finally {
      this.#homeTaps.delete(relay);
      if (opened && !this.#started && this.#links.get(relay) === opened) { await this.#drain(); await this.#hangUp(opened); }
    }
  }
  /** A home relay's GRP code: GET /park/<hash> → the long invite, or null (unknown, expired). */
  async fetchGroupCode(relay, hash) {
    const r = await http(this.platform, `${(checkRelay(relay), endpointOf(relay, this.endpoints)).http}/park/${hash}`);
    if (r.status === 404) return null;
    if (r.status !== 200) refuse('connect', `${relay}: ${statusWhy(r, 'GET /park')}`, r);
    return r.body?.ok === true && r.body.group === true && typeof r.body.invite === 'string' ? r.body.invite : null;
  }
  /** A supergroup's name card at a home relay: GET /group/<name> → the answer, unchecked (group2.mjs checkCard), or null (no such name, or its slot ended). */
  async fetchGroupCard(relay, name) {
    const r = await http(this.platform, `${(checkRelay(relay), endpointOf(relay, this.endpoints)).http}/group/${encodeURIComponent(name)}`);
    if (r.status === 404) return null;
    if (r.status !== 200 || r.body?.ok !== true) refuse('connect', `${relay}: ${statusWhy(r, 'GET /group')}`, r);
    return r.body;
  }
  /** The listed public supergroups of a home relay: GET /groups → [{ name, about }], a page of 100 by name after `after`. */
  async fetchGroupList(relay, after = '') {
    const r = await http(this.platform, `${(checkRelay(relay), endpointOf(relay, this.endpoints)).http}/groups${after ? `?after=${encodeURIComponent(after)}` : ''}`);
    if (r.status !== 200 || r.body?.ok !== true || !Array.isArray(r.body.groups)) refuse('connect', `${relay}: ${statusWhy(r, 'GET /groups')}`, r);
    return r.body.groups.filter((g) => typeof g?.name === 'string' && typeof g.about === 'string').map((g) => ({ name: g.name, about: g.about }));
  }
  takeGroups() { return this.#locked(({ st }) => { const l = st.groups ?? []; st.groups = []; return l; }); }
  takeDevices(pick) {
    if (typeof pick !== 'function') return this.#locked(({ st }) => { const l = st.devices ?? []; st.devices = []; return l; });
    // Only those pick() says (a seat's page takes its standbys' call messages before the device round); the rest wait.
    return this.#locked(({ st }) => { const l = st.devices ?? [], took = l.filter((m) => pick(m)); if (took.length) st.devices = l.filter((m) => !took.includes(m)); return took; });
  }

  // ---- mirroring (multi-device M2, mirror.mjs): only a seat sets it, to its standbys' device DIDs
  #mirrorOn = null;
  /**
   * The device DIDs every Item goes to (the seat's live standbys without mirror: false; [] or null: none, and what
   * waited is dropped). From now on what this carrier receives (messages, files) or sends (not its own labels) is
   * kept as an Item in the same lock as the inbox item, before the PUBACK, and the next round sends one `mirror`
   * per device. → the DIDs.
   */
  setMirror(dids) {
    const to = [...new Set(Array.isArray(dids) ? dids.filter((d) => typeof d === 'string' && d.startsWith('did:sigelo:')) : [])].sort();
    this.#locked(({ st }) => {
      if (to.length === 0) { delete st.mirror; return; }
      st.mirror = { to, items: st.mirror?.items ?? [], seq: st.mirror?.seq ?? {} };
    });
    this.#mirrorOn = to.length > 0;
    return to;
  }
  /** Items the caller filed itself (a group's message, a handover's) passed on at the next round as well. → how many were kept. */
  mirrorItems(items) {
    if (!Array.isArray(items) || items.length === 0) return 0;
    return this.#locked(({ st }) => { let n = 0; for (const it of items) if (this.#mirrorKeep(st, { item: it })) n++; return n; });
  }
  /** The device DIDs mirrored to now ([]: none). */
  mirrorTo() { return this.#read(({ st }) => st.mirror?.to?.slice() ?? []); }
  /** What waits to be passed on (mirrorPendingOf this state): for a handover. */
  mirrorPending() { return this.#read(({ st }) => mirrorPendingOf(st)); }
  // An Item kept for the standbys: not from or to one of them, only what a chat shows (MIRRORED; the caller's own Items, from
  // mirrorItems, MIRROR_FILED too). → whether it was kept.
  #mirrorKeep(st, m) {
    const to = st.mirror?.to;
    if (!to?.length) return false;
    let it = m.item !== undefined ? m.item : itemOf(m);
    if (!it || to.includes(it.contact) || !(MIRRORED.test(it.label) || (m.item !== undefined && MIRROR_FILED.test(it.label)))) return false;
    // A photo's preview goes without its album id (as a file's Item carries none): a standby of an app before albums checks
    // the preview's members exactly and showed the whole preview as text. Its caption stays (every standby takes it).
    if (it.label.replace(/#[a-z2-7]{6}$/, '') === PHOTO_LABEL && isObject(it.content) && Object.hasOwn(it.content, 'album')) { const { album: _a, ...c } = it.content; it = { ...it, content: c }; }
    const q = st.mirror.items;
    if (q.some((x) => x.id === it.id && x.dir === it.dir)) return false;
    q.push(it);
    if (q.length > MIRROR_QUEUE) { st.dropped.mirror_full = (st.dropped.mirror_full ?? 0) + q.length - MIRROR_QUEUE; q.splice(0, q.length - MIRROR_QUEUE); }
    return true;
  }
  // The round's mirrors: the Items kept, as one message per live device (more when larger than MIRROR_MAX), into
  // its outbox under DEVICE_LABEL; then none wait. A device that is no live contact here gets none of them.
  #mirrorRound({ store, st }) {
    const m = st.mirror;
    if (!m?.items?.length) return;
    for (const d of m.to) {
      const c = store.lookup(d);
      if (!c || c.revoked || !c.pair_key) continue;
      const msgs = mirrorMessages(m.items, m.seq[d] ?? 0), outbox = this.#entry(st, c.did).outbox;
      for (const x of msgs) outbox.push({ id: randomId(), label: DEVICE_LABEL, content: x });
      m.seq[d] = msgs.at(-1)?.seq ?? m.seq[d];
    }
    m.items = [];
  }

  /**
   * The envelopes held (#drop: epoch_unknown, prekey_unknown, prekey_reused) opened again, as after a handover's
   * state came: those that open now become messages (events, the inbox), those that still fail the same way stay
   * until HELD_S, the rest go. No session. → { opened, held }.
   */
  retryHeld() {
    const events = [];
    const r = this.#locked((ctx) => {
      const { now, st } = ctx, keep = [];
      let opened = 0;
      for (const [k, v] of Object.entries(st.held_alt ?? {})) if (!(v?.at > now - HELD_S)) delete st.held_alt[k];
      for (const h of (st.held_env ?? []).filter((x) => x.at > now - HELD_S)) {
        try { events.push(...this.#onPeer(ctx, h.did, h.topic, unb64(h.bytes))); opened++; } catch (e) {
          if (!(e instanceof MsgError)) throw e;
          if (!RESYNC_CHECKS.has(e.check)) continue;
          const got = this.#onAlt(ctx, h);
          if (got) { events.push(...got); opened++; } else keep.push(h);
        }
      }
      // An older state's bloat (before boundHeld) trimmed here too, a blocked contact's gone.
      const { kept } = boundHeld(keep, now, (did) => { try { return ctx.store.blockedOf(ctx.store.lookup(did)); } catch { return false; } });
      if (kept.length) st.held_env = kept; else delete st.held_env;
      if (st.held_alt && Object.keys(st.held_alt).length === 0) delete st.held_alt;
      return { opened, held: kept.length };
    });
    for (const e of events) this.#emit(e);
    return r;
  }
  // A held envelope opened under another copy's session of its writer (held_alt, mergeHeld): that session in place for
  // the opening only, then kept advanced in held_alt; this state's own session and its resync mark stay as they were.
  // → the events, or null (no such session, or it cannot open it either).
  #onAlt(ctx, h) {
    const alt = ctx.st.held_alt?.[h.did];
    if (!alt?.session) return null;
    const e = this.#entry(ctx.st, h.did), own = e.session, due = e.resync_due;
    e.session = alt.session;
    try { const ev = this.#onPeer(ctx, h.did, h.topic, unb64(h.bytes)); alt.session = e.session; return ev; } catch (x) {
      if (x instanceof MsgError) return null;
      throw x;
    } finally { e.session = own; e.resync_due = due; }
  }
  /**
   * Another copy's sessions (an old seat's carrier state, from a handover's snapshot, multi-device M3): each live contact's
   * kept beside this state's as held_alt for HELD_S, never in place of it (this state's epochs stay the ones that send),
   * then retryHeld: an envelope held here that this state cannot open opens under that copy's. → retryHeld's { opened, held }.
   */
  mergeHeld(other) {
    this.#locked(({ now, store, st }) => {
      const alt = { ...(st.held_alt ?? {}) };
      for (const [did, x] of Object.entries(isObject(other?.peers) ? other.peers : {})) {
        const c = store.lookup(did);
        if (!c || c.revoked || !c.pair_key || !isObject(x?.session)) continue;
        alt[c.did] = { session: x.session, at: now };
      }
      if (Object.keys(alt).length) st.held_alt = alt;
    });
    return this.retryHeld();
  }
  /** Envelopes held, and whether another copy's sessions are here to try them with (mergeHeld). → { held, alt }. */
  heldCount() { return this.#read(({ st }) => ({ held: st.held_env?.length ?? 0, alt: Object.keys(st.held_alt ?? {}).length })); }
  // pick(message) → take it (default all); the rest stay for a later take (an engine's).
  takeCalls(pick = () => true) { const took = this.#calls.filter((m) => pick(m)); this.#calls = this.#calls.filter((m) => !took.includes(m)); return took; }
  takeTransfers(pick = () => true) { return this.#locked(({ st }) => { const l = st.transfers ?? [], took = l.filter((m) => pick(m)); st.transfers = l.filter((m) => !took.includes(m)); return took; }); }
  // A file a transfer saved whole (transfer-node.mjs): an inbox item as #onFile makes one, kept for
  // inbox() (keep) and handed to onEvent. item: { type: 'file', from, contact, name, size, sha256, path, … }.
  deliver(item) {
    const it = { ...item, received: item.received ?? this.#read(({ now }) => now) };
    this.#locked(({ st }) => {
      this.#mirrorKeep(st, it);
      if (!this.keep) return;
      st.inbox.push(it);
      if (st.inbox.length > INBOX_MAX) { const n = st.inbox.length - INBOX_MAX; st.inbox.splice(0, n); st.dropped.inbox_full = (st.dropped.inbox_full ?? 0) + n; }
    });
    this.#emit(it);
    return it;
  }
  // A copy of this state may have sent and received after it was taken (devices.md §4.3: the seat
  // moved, the state came in a snapshot). Every session with `only`'s contacts (default: all live)
  // starts afresh, as after a rotation: the outgoing epoch ends, the contact's one-time prekeys
  // count as spent (epochs begin on its last-resort key until its fresh bundle comes), and a fresh
  // bundle of ours goes at the next round. retire: ours are retired and every one-time key replaced
  // (take --force: the other copy may be a thief's). No session needed. → the contacts restarted.
  freshEpochs({ only, retire = false } = {}) {
    return this.#locked(({ now, me, store, st }) => {
      const want = only ? new Set(only) : null, done = [];
      for (const c of Object.values(store.load().s.contacts)) {
        if (c.revoked || !c.pair_key || (want && !want.has(c.did))) continue;
        const s = this.#restore(st, store, me, c.did);
        if (!s) continue;
        restartEpoch(s);
        if (s.out.prekeys) for (const k of s.out.prekeys.keys) s.out.used.add(k.id);
        if (retire) s.in.prekeys.retire(now);
        this.#persist(st, s);
        const e = this.#entry(st, c.did);
        e.prekeys_resend = true;
        if (retire) e.renew = true;
        done.push(c.did);
      }
      return done;
    });
  }
  setLink(who, link) { return this.#locked(({ now, store }) => store.setLink(who, link, now)); }
  // A new link with a contact an ended link revoked: a one-use permit for its pairing (store.mjs relink).
  relink(did, id, until) { return this.#locked(({ now, store }) => store.relink(did, id, until, now)); }
  // The original DID that paired through this agent's code `nonce` (its inviteNonce, readCode().nonce),
  // or null: none yet, or the code's life plus a day is over (enrol.mjs answers only that DID).
  answeredBy(nonce) { return this.#read(({ now, st }) => { const a = Object.hasOwn(st.answered, nonce) ? st.answered[nonce] : null; return a && a.exp > now ? a.did : null; }); }

  // A contact's full bundle, from wherever it came (the UI reads its local agents' files): verified
  // here; → { did, tier, ours }, or null when it is no contact's.
  observe(bundle) {
    return this.#locked(({ now, store }) => {
      let r;
      try { r = verify(bundle, now); } catch (e) { fail('bundle', `REJECT: ${e.message}`); }
      const c = store.lookup(r.chain[0]);
      if (!c || c.revoked || c.did !== r.chain[0]) return null;
      const tier = store.observe(c.did, r, now);
      return { did: c.did, tier, ours: store.oursOf(store.lookup(c.did), now) };
    });
  }

  // ended: {id, by, at} when a link's end forgets it (link.mjs), so a new link may pair it again.
  async forget(did, { ended = null } = {}) {
    const c = this.#locked(({ store, st }) => {
      const c = store.revoke(did, ended);
      delete st.peers[c.did];
      st.pending = st.pending.filter((p) => p.peer !== c.did);
      this.#sweepSpool(st);
      return c;
    });
    this.#routes = new Map();
    // Revoked here whatever the relay says; offline: its mailboxes are given up at a later round.
    let offline = null;
    try { await this.#session([c.relay]); } catch (e) { this.lastError = e; offline = e instanceof MsgError ? e.message : `connect: ${e.message}`; }
    const released = this.#read(({ st }) => !Object.values(st.relays[c.relay]?.claims ?? {}).some((x) => x.peer === c.did));
    return { name: c.name, did: c.did, revoked: true, released, ...(offline && { offline }) };
  }

  // ---- the market's lane (market.mjs; relay/listings.mjs "The ask lane")

  #laneTopics() { try { const l = this.#lane?.topics?.() ?? []; return Array.isArray(l) ? l.filter((t) => LANE_TOPIC.test(t)) : []; } catch { return []; } }
  // SUBSCRIBE at QoS 0 (the lane is never queued) → Map topic → null (granted) or the refusal { code, detail }.
  async #laneSub(link, topics) {
    const out = new Map();
    for (let i = 0; i < topics.length && link.up; i += MAX_TOPICS) {
      const chunk = topics.slice(i, i + MAX_TOPICS);
      link.collect = [];
      let granted, notes;
      try {
        granted = await link.request('SUBACK', (cb) => link.client.subscribe(chunk, { qos: 0 }, (err, _subs, packet) =>
          (packet?.granted ? cb(null, packet.granted) : cb(new MsgError('connect', err?.message ?? 'no SUBACK')))));
        notes = link.collect;
      } finally { link.collect = null; }
      const why = notes.find((n) => LANE_CODES.has(n.code)) ?? { code: 'subscribe', detail: 'refused by the relay' };
      chunk.forEach((t, j) => out.set(t, granted[j] === 128 ? why : null));
    }
    return out;
  }
  async #laneUnsub(link, topics) {
    if (!link.up || topics.length === 0) return;
    await link.request('UNSUBACK', (cb) => link.client.unsubscribe(topics, (err) => cb(err && new MsgError('connect', err.message))));
  }
  // One PUBLISH at QoS 1 on the lane → null, or the relay's refusal (its notice, written before the PUBACK).
  async #lanePub(link, t, bytes) {
    // The flush rule (#publish): nothing leaves before the state is committed, the lane included.
    await this.platform.flush();
    await this.#throttle(link);
    link.collect = [];
    try {
      const id = await link.request('PUBACK', (cb) => link.client.publish(t, bytes, { qos: 1 }, (err, packet) => (err ? cb(new MsgError('connect', err.message)) : cb(null, packet?.messageId))));
      return link.collect.find((n) => LANE_CODES.has(n.code) && (n.id === undefined || n.id === id)) ?? null;
    } finally { link.collect = null; }
  }
  // Each round at the own relay: the lane's ask topics held (QoS 0), those it no longer names given up.
  async #laneRound(link) {
    const want = this.#laneTopics(), fresh = want.filter((t) => !link.laneIn.has(t));
    if (fresh.length > 0) {
      for (const [t, why] of await this.#laneSub(link, fresh)) {
        if (why === null) link.laneIn.add(t); else this.#emit({ type: 'notice', relay: link.relay, code: why.code, detail: why.detail, lane: t });
      }
    }
    const gone = [...link.laneIn].filter((t) => !want.includes(t));
    if (gone.length > 0 && link.up) { await this.#laneUnsub(link, gone); for (const t of gone) link.laneIn.delete(t); }
  }

  /**
   * The market's lane (market.mjs): lane = { topics() → the ask topics this agent holds (k/ + 32 hex), onMessage(topic, bytes)
   * an ask on one of them (memory only; queue work with laneSend, never block), onRound() → Promise its periodic work
   * (each hourly round: renewals) } or null. A started carrier subscribes to the topics after every connect, at each round
   * and at once here; the own relay counts as in use while there are any.
   */
  setLane(lane) {
    if (lane !== null && (typeof lane !== 'object' || typeof lane.topics !== 'function')) throw new TypeError('setLane: { topics(), onMessage(topic, bytes), onRound()? } or null');
    this.#lane = lane;
    const own = this.#links.get(this.relay);
    if (own) own.laneIn.clear();
    if (!this.#started) return;
    if (own?.up) this.#refreshSoon(this.relay);
    else if (this.#laneTopics().length > 0 && !this.#timers.has(this.relay) && !this.#connecting.has(this.relay)) this.#retry(this.relay, 0);
  }
  /** The ask topics again at once (after a POST /listings made one an ask topic). */
  laneRefresh() { const own = this.#links.get(this.relay); if (own) { own.laneIn.clear(); if (own.up) this.#refreshSoon(this.relay); } }
  /** Whether the own relay's session holds each ask topic now → { topic: true | false }. */
  laneHeld() { const own = this.#links.get(this.relay); return Object.fromEntries(this.#laneTopics().map((t) => [t, Boolean(own?.up && own.laneIn.has(t))])); }

  /**
   * Asks on the lane, at this agent's own relay: for each { topic, bytes, reply }, its reply topic held (QoS 0), then the
   * ask published; frames on the reply topics gathered until done(results) or ms. A session of its own when not started.
   * → Map reply → { frames: [bytes], refused: { code, detail } | null }.
   */
  async laneAsk(asks, { ms = 20000, done = () => false, started, keep = false } = {}) {
    const out = new Map(asks.map((a) => [a.reply, { frames: [], refused: null }]));
    for (const a of asks) {
      if (!LANE_TOPIC.test(a.topic) || !LANE_TOPIC.test(a.reply) || !(a.bytes instanceof Uint8Array)) fail('lane', 'an ask is { topic, reply: k/ and 32 hex, bytes }');
      a.wait = (b) => out.get(a.reply).frames.push(b);
      this.#laneWait.set(a.reply, a.wait);
    }
    const serial = (work) => new Promise((resolve, reject) => this.#later(() => work().then(resolve, reject)));
    let link = this.#links.get(this.relay), opened = null;
    try {
      if (!link?.up) link = opened = await this.#connect(this.relay, started);
      await serial(async () => {
        if (!link.up) fail('connect', `the connection to ${this.relay} closed`);
        const subs = await this.#laneSub(link, asks.map((a) => a.reply));
        for (const a of asks) {
          const why = subs.get(a.reply) ?? null;
          if (why) { out.get(a.reply).refused = why; continue; }
          const r = await this.#lanePub(link, a.topic, a.bytes);
          if (r) out.get(a.reply).refused = { code: r.code, detail: r.detail };
        }
      });
      const end = Date.now() + ms;
      while (Date.now() < end && link.up && !done(out)) await sleep(40);
      // keep (a started carrier): the reply topics stay held, for laneListen (the relay frees them 60 s after the ask).
      if (!(keep && this.#started)) await serial(async () => { await this.#laneUnsub(link, asks.map((a) => a.reply)); }).catch(() => {});
    } finally {
      for (const a of asks) if (this.#laneWait.get(a.reply) === a.wait) this.#laneWait.delete(a.reply);
      if (opened && !this.#started && this.#links.get(this.relay) === opened) { await this.#drain(); await this.#hangUp(opened); }
    }
    return out;
  }
  /**
   * A reply topic held by this agent for a while (laneAsk's, kept): frames on it go to onFrame(bytes) until stopped.
   * → { stop() }. Only on a connected own relay; nothing is subscribed by itself (laneAsk did it).
   */
  laneListen(reply, onFrame) {
    if (!LANE_TOPIC.test(reply)) fail('lane', 'a reply topic is k/ and 32 hex');
    this.#laneWait.set(reply, onFrame);
    return { stop: () => { if (this.#laneWait.get(reply) === onFrame) this.#laneWait.delete(reply); } };
  }
  /** Frames to a reply topic on the own relay's session (the answer to an ask) → null, or the first refusal { code, detail }. */
  laneSend(topic, frames, { started } = {}) {
    return new Promise((resolve, reject) => this.#later(async () => {
      try {
        let link = this.#links.get(this.relay), opened = null;
        if (!link?.up) {
          if (this.#started) fail('connect', `not connected to ${this.relay}`);
          link = opened = await this.#dial(this.relay, started);
        }
        try {
          for (const f of frames) { const r = await this.#lanePub(link, topic, f); if (r) return resolve({ code: r.code, detail: r.detail }); }
          resolve(null);
        } finally { if (opened && this.#links.get(this.relay) === opened) await this.#hangUp(opened); }
      } catch (e) { reject(e); }
    }));
  }
  /**
   * An HTTP call at this agent's own relay (the market's /listings): GET as it is; any other method with the login
   * fields of POST /park (a fresh challenge each) merged into body. → { status, body }.
   */
  async relayHttp(method, path, body = null, { started } = {}) {
    const ep = endpointOf(this.relay, this.endpoints);
    if (method !== 'GET') {
      // A login with proof of work over HTTP proves nothing lasting (relay/listings.mjs: pow): one session first, then none.
      const proven = this.#read(({ st }) => st.relays[this.relay]?.proven === true);
      if (!proven && !this.#links.get(this.relay)?.up) await this.#session([this.relay], {}, started);
    }
    // A connection closed before any byte of the answer (a kept-alive socket the relay closed as this call went out) is
    // tried once more on a fresh one, with a fresh login (the first one's nonce may be spent): never said as the answer.
    for (let i = 0; ; i++) {
      let b = body;
      if (method !== 'GET') {
        const creds = await this.#credentials(this.relay, ep, started);
        b = { username: creds.username, client_id: creds.clientId, password: creds.password, ...(body ?? {}) };
      }
      try {
        const r = await http(this.platform, `${ep.http}${path}`, { method, ...(b !== null && { body: JSON.stringify(b) }) });
        return { status: r.status, body: r.body, retryAfter: r.retryAfter };
      } catch (e) { if (i > 0 || !closedEarly(e)) throw e; }
    }
  }
  /**
   * A GET of bytes at this agent's own relay, no login (GIF search's loops and stills, relay/gifs.mjs): at most max bytes,
   * no redirect followed. → { status, type, bytes, body (parsed JSON of a refusal, else null), retryAfter }.
   */
  async relayBytes(path, max) {
    const ep = endpointOf(this.relay, this.endpoints), url = `${ep.http}${path}`, at = where(url);
    let res;
    try { res = await this.platform.fetch(url, { method: 'GET', signal: AbortSignal.timeout(HTTP_MS * 2) }); } catch (e) {
      fail('connect', `cannot reach the relay at ${at} (${e.name === 'TimeoutError' ? 'no answer in time' : e.cause?.code ?? e.message})`);
    }
    if ((res.status >= 300 && res.status < 400) || res.type === 'opaqueredirect') { try { await (res.body?.cancel?.() ?? res.body?.destroy?.()); } catch {} fail('connect', `${at}: answered ${res.status}, a redirect, which this client does not follow`); }
    if (Number(res.headers.get('content-length') ?? 0) > max) { try { await (res.body?.cancel?.() ?? res.body?.destroy?.()); } catch {} fail('too_large', `${at}: over ${max} bytes`); }
    const chunks = [];
    let n = 0;
    try {
      for await (const chunk of res.body ?? []) { n += chunk.length; if (n > max) fail('too_large', `${at}: over ${max} bytes`); chunks.push(chunk); }
    } catch (e) { if (e instanceof MsgError) throw e; fail('connect', `${at}: the answer broke off (${e.cause?.code ?? e.message}): try again`); }
    const bytes = concatBytes(...chunks), type = String(res.headers.get('content-type') ?? '').split(';')[0].trim().toLowerCase();
    let body = null;
    if (res.status !== 200) { try { body = parseBytes(bytes); } catch {} }
    const after = Number(res.headers.get('retry-after'));
    return { status: res.status, type, bytes, body, retryAfter: Number.isSafeInteger(after) && after > 0 ? after : null };
  }

  // ---- staying connected

  /** started: 'user' when the human opened this (the page's start): its first login asks past the cap (pow_confirm). */
  async start({ started } = {}) {
    if (this.#started) return;
    this.#started = true;
    for (const r of this.#relaysInUse()) this.#retry(r, 0, started);
    // A round that throws (a state file unreadable a moment, its lock held past its wait) is said as an error event and
    // tried again at the next tick: it never ends the process the carrier runs in (a watcher, a host, the page).
    const safe = (f, what) => () => { try { f(); } catch (e) { this.#emit({ type: 'error', check: e?.check ?? what, detail: String(e?.message ?? e) }); } };
    this.#tick = setInterval(safe(() => this.#round(), 'round'), this.tick);
    this.#tick.unref?.();
    this.#live = setInterval(safe(() => this.#liveCheck(), 'liveness'), this.#liveness[1]);
    this.#live.unref?.();
    this.#renewSoon();
  }

  // While visible: each session up that heard nothing for liveness[0] ms is pinged; nothing back in liveness[2] ms, cut.
  #liveCheck() {
    let vis = false;
    try { vis = this.#visible() === true; } catch {}
    if (!this.#started || !vis) return;
    const [idle, , wait] = this.#liveness;
    for (const l of this.#links.values()) if (l.up && Date.now() - l.heard >= idle) void this.#probe(l, true, wait, true);
  }

  // force (sync, the caller's): a relay waiting for its next automatic try (#powWait) is tried now too.
  #round(force = false) {
    this.#later(() => this.#locked((ctx) => this.#expireKeys(ctx)));
    // The market (setLane): its ask topics subscribed afresh (a relay may have dropped a hold), and its own work (renewals).
    const own = this.#links.get(this.relay);
    if (own) own.laneIn.clear();
    if (this.#lane?.onRound) this.#later(async () => { try { await this.#lane?.onRound?.(); } catch (e) { this.#emit({ type: 'error', check: e.check ?? 'lane', detail: e.message }); } });
    this.#renewSoon();
    for (const l of this.#links.values()) l.absent.clear();   // an absent contact may be back: try once more
    for (const r of this.#relaysInUse()) {
      if (force) this.#unwait(r);
      if (this.#links.get(r)?.up) this.#refreshSoon(r);
      else if (!this.#timers.has(r) && !this.#connecting.has(r)) this.#retry(r, 0);
    }
  }

  /** One round now (claims for a new week, queued messages), then wait as `inbox` does. */
  async sync({ wait = 0 } = {}) {
    if (this.#started) { this.#round(true); await this.#idle({ max: Math.max(DRAIN, wait * 1000) }); await this.#renewDue(); return; }
    await this.#session(this.#relaysInUse(), { max: Math.max(DRAIN, wait * 1000) });
    await this.#renewDue();
  }

  #unwait(relay) {
    if (!this.#powWaits.delete(relay)) return;
    clearTimeout(this.#timers.get(relay));
    this.#timers.delete(relay);
  }

  /** A nudge from outside (the phone woke): each relay in use down and not already waiting, a retry with the backoff; automatic (no proof-of-work confirmation). */
  // now (a push wake: mail waits at the relay): at once, past a backoff's wait already set.
  // probe: a session believed up is checked (#probe); the relay that woke us saw none, or one that took no delivery.
  wake({ now = false, probe = false } = {}) {
    if (!this.#started) return;
    for (const r of this.#relaysInUse()) {
      const l = this.#links.get(r);
      if (l?.up) { if (probe) void this.#probe(l, now, WAKE_PROBE_MS); continue; }
      if (this.#connecting.has(r)) continue;
      if (now && this.#timers.has(r) && !this.#powWaits.has(r)) { clearTimeout(this.#timers.get(r)); this.#timers.delete(r); }
      if (!this.#timers.has(r)) this.#retry(r, now ? 0 : undefined);
    }
  }

  /**
   * Back in front (visible again, the activity resumed, a page thawed, a push wake): each session believed up is pinged and
   * must answer within RESUME_PROBE_MS (else cut and dialled at once, the backoff reset), and what it sends in the next
   * RESUME_WINDOW_MS waits RESUME_ACK_MS for its acknowledgement; each relay down is dialled at once, the backoff reset.
   * network (the network changed): a session is pinged even if it heard something within RESUME_PROBE_MS.
   */
  resume({ network = false } = {}) {
    if (!this.#started) return;
    const t = Date.now();
    for (const r of this.#relaysInUse()) {
      const l = this.#links.get(r);
      if (l?.up) { l.resumed = t; if (network || t - l.heard >= RESUME_PROBE_MS) void this.#probe(l, true, RESUME_PROBE_MS, true); continue; }
      if (this.#connecting.has(r) || this.#powWaits.has(r)) continue;
      // The backoff reset and a dial at once at most once per RESUME_RESET_MS a relay: a resume within it keeps the wait
      // (a signal looped by a control never logs in at each call; the relay's login brake stays untouched).
      if (t - (this.#resetAt.get(r) ?? -Infinity) < RESUME_RESET_MS) { if (!this.#timers.has(r)) this.#retry(r); continue; }
      this.#resetAt.set(r, t);
      clearTimeout(this.#timers.get(r)); this.#timers.delete(r); this.#attempts.delete(r);
      this.#retry(r, 0);
    }
  }

  /** Is the own relay's session up (a transfer's automatic retry waits for it rather than queue offers in the outbox). */
  connected() { return this.#links.get(this.relay)?.up === true; }

  /**
   * A session believed up, checked. ping: a PINGREQ, and any byte read within ms answers (the relay's PINGRESP, or anything
   * else it sends meanwhile); else a SUBSCRIBE to the notice topic (the one every login makes: nothing new held) whose
   * SUBACK must come within ms. None: the socket is dead without a word (a NAT that forgot it, a network left, a page frozen
   * past the relay's keepalive); it is cut (#dead) and dialled again, at once with now. One probe per link at a time; not
   * through link.request (one request in flight: a publish waiting is left alone).
   */
  async #probe(link, now, ms, ping = false) {
    if (link.probing) return;
    link.probing = true;
    const from = Date.now();
    const answered = await new Promise((done) => {
      let poll = null;
      const t = setTimeout(() => { clearInterval(poll); done(link.heard >= from); }, ms);
      const fin = (v) => { clearTimeout(t); clearInterval(poll); done(v); };
      try {
        if (ping && typeof link.client.sendPing === 'function') {
          link.client.sendPing();
          poll = setInterval(() => { if (link.heard >= from) fin(true); }, Math.min(100, ms));
        } else link.client.subscribe(NOTICE, { qos: 0 }, (err) => fin(!err));
      } catch { fin(false); }
    });
    link.probing = false;
    if (answered || this.#links.get(link.relay) !== link || !link.up) return;
    this.#dead(link, now);
  }

  // A dead socket (a probe unanswered, an acknowledgement missing right after a resume): our own hang-up (closing: #closed
  // keeps no "the relay ended it" for the backoff and dials nothing); the dial is here, once the socket is gone: at once with
  // now (the backoff reset), else with the backoff. The page says "Reconnecting…" meanwhile (event reconnecting {on}).
  #dead(link, now = true) {
    const r = link.relay;
    if (link.closing || this.#links.get(r) !== link) return;
    link.closing = true;
    if (this.#started && now && !this.#reconnecting.has(r)) { this.#reconnecting.add(r); this.#emit({ type: 'reconnecting', relay: r, on: true }); }
    link.client.once('close', () => {
      if (!this.#started || this.#timers.has(r) || this.#connecting.has(r) || this.#links.get(r)?.up) return;
      if (now) this.#attempts.delete(r);
      this.#retry(r, now ? 0 : undefined);
    });
    try { link.client.end(true); } catch {}
  }

  /**
   * The human's "Try now": a login now at each relay in use that is not
   * connected, as a search they started: past the day's POW_SEARCHES it throws pow_confirm, and
   * { confirmed: true } goes on. → { tried: [relays] }; throws as the login does.
   */
  async tryNow({ confirmed = false } = {}) {
    const started = confirmed ? 'confirmed' : 'user', todo = this.#relaysInUse().filter((r) => !this.#links.get(r)?.up && !this.#connecting.has(r));
    for (const r of todo) {
      this.#unwait(r);
      clearTimeout(this.#timers.get(r));
      this.#timers.delete(r);
      this.#powFails.delete(r);
      this.#attempts.delete(r);
    }
    if (!this.#started) { await this.#session(todo, {}, started); return { tried: todo }; }
    for (const r of todo) {
      try { await this.#connect(r, started); } catch (e) {
        this.#emit({ type: 'error', relay: r, check: e.check ?? 'connect', detail: e.message, ...(e.next !== undefined && { next: e.next }) });
        if (!(PERMANENT.has(e.check) || e.permanent)) this.#retry(r);
        throw e;
      }
    }
    return { tried: todo };
  }

  async stop() {
    this.#started = false;
    clearInterval(this.#tick);
    clearInterval(this.#live);
    if (this.#reconnecting.size) { for (const r of this.#reconnecting) this.#emit({ type: 'reconnecting', relay: r, on: false }); this.#reconnecting.clear(); }
    for (const t of this.#timers.values()) clearTimeout(t);
    this.#timers.clear();
    this.#powWaits.clear();
    await this.#drain();
    for (const link of [...this.#links.values()]) await this.#hangUp(link);
  }
}

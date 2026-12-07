<!-- SPDX-License-Identifier: AGPL-3.0-only -->
# Profile: who you are, served from your own device

**In the app.** Me → My profile: picture (also your chat picture), cover, display name (≤ 40 characters), about
(≤ 500, the chat's formatting), up to 5 `https` links, and **Who sees this** under each part: profile, story, what you
sell, what you need. Publish saves and publishes at once. Write a post from My profile; Kept profiles is under Me.

**Who sees this.** *Everyone with my code or link*: anyone holding your DID or your public code may ask while your
device runs; they also learn when it is online. *My contacts*: paired contacts you have not blocked. *Only me*: nobody.
A part someone may not see is answered exactly as an empty one: a stranger cannot tell private from none. The market
notice shows once before anything is public.

**Story.** Dated posts: text ≤ 2,000 characters, up to 4 photos (≤ 512 KB each, a small preview inline), one clip
(≤ 2 MB, ≤ 20 s). Each post is shown at most as widely as the story's own setting. 500 posts, newest first, 20 a page;
32 MB of files a profile. An edit keeps the post; a deletion vanishes at the next ask. Copies others already read stay
with them.

**Files.** `<identity>.profile.json` (the profile), `<identity>.story.json` (the posts with their signatures),
`<identity>.profile/` (cover, photos, clips by SHA-256), `<identity>.profile-state.json` (0600: the pointer, marks,
kept profiles, copies asked). Each view, post and part is signed as a `sigelo-statement/0` over the hash of its JCS.

**Reach.** One row at your relay, keyed by SHA-256("sigelo-profile/0" ‖ your DID), on your market ask topic, counted
with your listings (20 free, 200 Pro); posted while a part is not Only me. Anyone holding the DID computes the key and
asks; the answer is sealed to their key and checked offline against your signature. Offline, nothing is served; a
contact's app shows its last copy and says from when. Unpublishing the market keeps the profile's row.

**Marks.** A new post sends a silent `sigelo-profile-mark/0` to contacts that read profiles (they asked one of yours
or sent a mark): a ring on your picture in their chat list and "New story" until they open your profile. No chat
line; a notification only with Settings → Notifications → Stories on.

**Keep.** A stranger's public profile can be kept: the app asks it again once a day, and its publisher sees your
identity ask each day (said once, at Keep). Contacts' profiles you opened are asked daily too.

**Badges.** Computed here from signed facts, never claimed by a profile: the identity's age, from its signed chain.

**Remote.** Reading your own profile and Kept is `read`; asking another's, fetching its files, Keep and Forget are
`chat` (asks carry your identity); saving, posting, files and publishing are `all`.

Routes: UI-API.md "Profile". Design: design/profile.md.

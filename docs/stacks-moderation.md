# Stacks moderation runbook

Reports, blocks and moderation holds live in Supabase and are only reachable from the **SQL editor** (Dashboard → SQL Editor). The app cannot read them, and they are not exposed through the Data API.

## Review open reports

```sql
select * from stacks_admin.open_reports;
```

Each row shows:
- the reason and the reporter's optional details;
- the username at the time of the report and the current username;
- both visibility settings;
- whether the member is already hidden;
- how many open reports they have;
- a snapshot of their public Stack;
- the profile picture at the time of the report (`reported_avatar_path`) and their current one (`current_avatar_path`).

Reporters' identities are not shown.

## View a reported profile picture

Photos are in the private **profile-pictures** bucket (Dashboard → Storage → profile-pictures), in a folder named after the member's `reported_public_id`. Open the file named in `reported_avatar_path` to see it.

A reported photo stays in Storage while its report is open, even if the member replaces or removes it, so you can still review it.

## Act on a report

| Goal | SQL |
| --- | --- |
| Hide the member from Discover People and close all their open reports | `select stacks_admin.hide_profile('<report_id>', 'Reason');` |
| Close a report without action | `select stacks_admin.dismiss_report('<report_id>', 'Reason');` |
| Take down the member's profile picture and close their open photo reports | `select stacks_admin.remove_profile_photo('<report_id>', 'Reason');` |
| Undo a hide | `select stacks_admin.restore_profile('<reported_public_id>');` |

`remove_profile_photo` takes the photo off the profile straight away (everyone sees initials again) and returns the file paths involved. The files are also deleted the next time the member changes their photo, or when their account is deleted. To delete them immediately, delete those files in Storage → profile-pictures. The member can upload a new photo. If they keep uploading inappropriate ones, use `hide_profile`.

A hidden member keeps their account and their own settings, but nobody can find or open their profile. To ask them to change a username or custom supplement name, email them from hello@suppro.co.uk.

## Usernames

Members can change their username once every 30 days (30 × 24 hours from their last choice). The database enforces this; it doesn't apply in the SQL editor.

| Goal | SQL |
| --- | --- |
| Rename a member (for example an offensive username), starting a new 30 days | `update public.public_profiles set username = 'new_name' where public_id = '<public_id>';` |
| Let a member change their username now | `update public.public_profiles set username_changed_at = now() - interval '720 hours' where public_id = '<public_id>';` |
| See when a member can next change it | `select username, username_changed_at + interval '720 hours' as can_change_at from public.public_profiles where public_id = '<public_id>';` |

## Filter words

Clearly offensive and impersonating terms are filtered automatically:
- usernames are refused when saved and hidden from discovery;
- custom supplement names are shown as "Custom supplement".

To add a term:

```sql
-- contains: matched anywhere (after removing punctuation and swapping 0→o, 1→i, $→s, …)
insert into public.public_profile_blocked_terms (term, match_mode) values ('newterm', 'contains');
-- token: matched as a whole word only, for short terms inside harmless words
insert into public.public_profile_blocked_terms (term, match_mode) values ('ass', 'token');
-- username only (e.g. impersonation)
insert into public.public_profile_blocked_terms (term, match_mode, applies_to) values ('ceo', 'token', 'username');
```

Changes take effect straight away. Existing usernames that match a new term disappear from discovery, but they aren't renamed. Check how many existing usernames are affected:

```sql
select username from public.public_profiles
where public.is_objectionable_public_text(username, 'username');
```

## Community Guidelines version

The guidelines shown in the app live in `app/me/community.jsx`. If you change them materially:
1. bump `COMMUNITY_TERMS_VERSION` in `features/stacks/stackPolicy.js`;
2. bump the date in a new migration that replaces `public.current_stacks_community_terms_version()`.

Members who are already public keep their earlier acceptance. Anyone who publishes for the first time after the change accepts the new version.

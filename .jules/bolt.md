# Bolt's Journal - slack-archive

## 2026-12-10 - Sort Slack timestamps by integer key, not per-comparison parsing
**Learning:** The backfill merger (createMessageMerger.messagesDesc/messagesAsc) and the cli.ts final sort both ordered messages with compareSlackTs, which splits and parseInts both timestamps on every comparison - O(n log n) string work. Slack ts sub-second fields have at most 6 digits, so `seconds * 1e6 + microseconds` is an exact integer key (safe in doubles until ~year 2242); padding subs to a fixed 6 digits is provably equivalent to compareSlackTs's pair-width padding. Decorate-sort-undecorate with an index tiebreak keeps V8's stable-sort semantics, and a >6-digit sub falls back to the comparator.
**Action:** When a comparator parses strings, hoist the parse into a per-element key computed once. Verify parity by comparing object identity order, old vs new, across randomized fixtures with duplicates, missing ts, and short subs - not just sorted-ness.

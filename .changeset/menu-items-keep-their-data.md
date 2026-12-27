---
"@loopress/wordpress-plugin": minor
---

Pushing a changed menu keeps the id of the items still in the file, and the data other plugins attached to them (an icon, a mega menu). Before, every item was created again and that data was lost. An item is recognized by what it links to, its fields and its place. It is created again, without that data, when its link changes, or when it could be one of several identical items. Items with the same link that are renamed and reordered in one edit can be matched by their place, and swap their data.

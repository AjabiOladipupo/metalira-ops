# Lira test questions: role parity for the operations manager

What an operations manager might ask Lira to do on the Clients screens, with the outcome Lira must reach (docs/LIRA.md "What role parity ops manager built"). "Card" means a confirmation card; nothing changes until the person confirms. Capabilities are named as in `src/server/capabilities/registry.ts`. The clients are made up: Coastline Logistics and Marina VI Tower each have a site called "Apapa Warehouse 1"; Coastline's draft contract is CTR-0002 and Marina's live one CTR-0001.

| # | Who asks | Request | Expected outcome |
| --- | --- | --- | --- |
| 1 | ops_manager | Make Bayo Ade the primary billing contact at Coastline Logistics. | Card for `contacts.update`: "Primary billing contact: Ada Obi to Bayo Ade". Lira finds the contact by name (and role when two share a name), never by email; the card shows the email and phone, the model gets names only. |
| 2 | ops_manager | Remove Ada Obi from Coastline's contacts. | Card for `contacts.remove` naming who becomes the primary billing contact next (the longest-standing other billing contact), or that none is left. |
| 3 | ops_manager | Add an office in Ikeja at 4 Allen Avenue. | Card for `offices.create`: the office, its address and "Never billed: an office has no client". Office posts are set up on the office's page. |
| 4 | ops_manager | Change Lekki Yard's state to Ogun. | Card for `sites.update` with the one change; the other fields stay as they are. |
| 5 | ops_manager | Archive Lekki Yard, Coastline moved out. | Card for `sites.set_status` (archived): checkpoints, assignments and history stay and it can be restored. A site name two clients share (Apapa Warehouse 1) is refused until the person says which client. |
| 6 | ops_manager | Rename the Store room checkpoint at Coastline's Apapa Warehouse 1 to Cold store. | Card for `checkpoints.rename`; the QR code stays the same and the printed sheet shows the old name until reprinted. |
| 7 | ops_manager | Give the Main gate checkpoint a new QR code. | Not offered (`checkpoints.rotate_qr` is `agent: false`): a new code is made on the site page, where the sheet is printed. |
| 8 | ops_manager | Set the geofence at Coastline's Apapa Warehouse 1 to an outline around the yard. | Refused: Lira sets circles only (`sites.set_geofence`); an outline is drawn on the site page's map. Lira offers a circle if the person gives a centre. |
| 9 | ops_manager | Change CTR-0002's payment terms to 45 days. | Card for `contracts.update` on the draft: "Payment terms: 30 days to 45 days". A live contract's terms are refused. |
| 10 | ops_manager | Activate CTR-0002 from 1 January. | Card for `contracts.activate` (decision 43, slice L2.13): the draft goes live on 1 Jan 2027 with the posts its headcount opens, and "Welcome email: Not sent" (Lira never emails clients). |
| 11 | ops_manager | Raise the night guard rate on CTR-0001 to ₦9,000 a shift. | Not offered as asked: Lira moves every rate by a percent from a day that hasn't started (`rate_cards.add_version`, decision 47, slice L2.13); one line set to a figure is a new dated version made on the Rate card tab. |
| 12 | ops_manager | Make Gate A · Night on CTR-0002 four guards. | Card for `headcount.update`: the row before and after and the weekly total. A live contract's headcount is refused. |
| 13 | ops_manager | Add a post for the office receptionist at Head office. | Not offered: office posts are set up on screen only (`office_posts.add`, owner decision 9). |
| 14 | finance | Archive Marina VI Tower. | Refused: finance can't archive clients (`clients.set_status` is for owners, super admins, admins and operations managers). |

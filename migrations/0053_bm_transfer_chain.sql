-- Hvilken overføringskjede som gjelder for organisasjonen. Cron starter en ny kjede når den gamle står stille,
-- og uten token fortsatte den gamle ved siden av. To kjeder hentet da de samme byggene samtidig og laget kopier.
ALTER TABLE bm_sources ADD COLUMN transfer_chain TEXT;

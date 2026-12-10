-- Koordinatene til bygget fra resolvar. Kartet bruker dem før adressesøket, og de finnes også for bygg uten gateadresse.
ALTER TABLE resolved_addresses ADD COLUMN lat REAL;
ALTER TABLE resolved_addresses ADD COLUMN lon REAL;
-- NULL på rader fra før koordinatene ble lagret. De slås opp på nytt.
ALTER TABLE resolved_addresses ADD COLUMN located_at INTEGER;
-- Adresser kartet ikke fant, prøves igjen med søket som tåler feil postnummer og matrikkeladresser.
DELETE FROM property_geocodes WHERE lat IS NULL;

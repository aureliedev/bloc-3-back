CREATE TABLE IF NOT EXISTS items (
  id SERIAL PRIMARY KEY,
  name VARCHAR(120) NOT NULL,
  category VARCHAR(40) NOT NULL,
  label VARCHAR(80) NOT NULL,
  price NUMERIC(10, 2) NOT NULL CHECK (price >= 0),
  icon VARCHAR(8) NOT NULL,
  description TEXT NOT NULL,
  owner_id VARCHAR(255)
);

INSERT INTO items (name, category, label, price, icon, description, owner_id)
SELECT name, category, label, price, icon, description, '09b28549-3f11-4051-a778-d12d01503057'
FROM (VALUES
('Polaroid Land Camera', 'tech', 'Tech rétro', 145, '◉', 'Un appareil instantané iconique pour les images qui restent.'),
('Walkman WM-2', 'tech', 'Tech rétro', 89, '▣', 'Le lecteur nomade qui a donné un visage au son des années 80.'),
('Vase Memphis 1984', 'design', 'Design', 120, '◒', 'Une pièce graphique inspirée du mouvement Memphis.'),
('Figurine Astro Boy', 'pop', 'Pop culture', 75, '✦', 'Une figurine culte pour les collectionneurs de science-fiction.'),
('Game Boy Pocket', 'tech', 'Tech rétro', 110, '▤', 'La console compacte qui tient dans toutes les poches.'),
('Lampe Mushroom', 'design', 'Design', 64, '◓', 'Une lampe douce aux lignes rondes pour un bureau singulier.')
) AS seed(name, category, label, price, icon, description)
ON CONFLICT DO NOTHING;

INSERT INTO items (name, category, label, price, icon, description)
VALUES ('Unassigned demo item', 'design', 'Design', 50, 'A', 'Item de demonstration sans proprietaire.')
ON CONFLICT DO NOTHING;

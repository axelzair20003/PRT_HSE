-- v4.31 : autoriser le type de document « catalog » (bibliothèque produits) — l'import échouait sur cette contrainte
alter table public.docs drop constraint docs_kind_check;
alter table public.docs add constraint docs_kind_check check (kind = any (array['inspection','action','observation','incident','permit','rams','event','equipment','chemical','metric','article','sub','plan','project','summary','catalog']));

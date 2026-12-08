const files = ["welcome", "map", "coop", "care", "chick", "egg", "father", "mother", "weasel", "pastoral-hero", "pastoral-market", "pastoral-trial", "pastoral-group", "market-stall-drink", "market-stall-stamp", "market-stall-basket", "market-stall-pot", "market-stall-jam", "market-stall-lantern", "week-yard", "week-straw", "week-sign", "ritual-dinner", "ritual-training", "ritual-family"];

export const gameArt = Object.fromEntries(files.map((name) => ["/art/" + name + ".webp", "./demo/art/" + name + ".webp"]));

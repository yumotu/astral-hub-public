type NamedProject = { id: string; name: string; briefStale?: boolean };

// Distinguish identical names in native selects too. Keep even stale entries
// in the comparison so a temporary read failure cannot change the labels.
export function projectLabels(projects: readonly NamedProject[]) {
  const names = projects.map(({ id, name }) => ({ id, name }));
  return new Map(
    findProjects(names, '').map(({ project, suffix }) => [
      project.id,
      suffix ? project.name + ' · 编号 ' + suffix : project.name,
    ]),
  );
}

function normalize(value: string) {
  return value.normalize('NFKC').toLowerCase().trim().replace(/\s+/gu, ' ');
}

// Built only inside the opened project. No capture text enters the directory index.
export function captureFinder<T extends { title: string; text: string }>(items: readonly T[]) {
  const index = items.map((item) => normalize(item.title + '\n' + item.text));
  return (query: string) => {
    const terms = normalize(query).split(' ').filter(Boolean);
    return terms.length
      ? items.filter((_, i) => terms.every((term) => index[i].includes(term)))
      : items;
  };
}

// Keep the directory order and ID. Neither progress text nor captures are search inputs.
export function findProjects<T extends NamedProject>(projects: readonly T[], query: string) {
  const terms = normalize(query).split(' ');
  const matches = projects.filter((project) => {
    if (project.briefStale) return false;
    const name = normalize(project.name);
    return terms.every((term) => name.includes(term));
  });
  const names = new Map<string, string[]>();
  for (const { id, name } of matches) {
    const key = normalize(name);
    const ids = names.get(key) ?? [];
    ids.push(id);
    names.set(key, ids);
  }
  return matches.map((project) => {
    const ids = names.get(normalize(project.name))!;
    // A short ID stays stable across sorting. Expand it if two suffixes collide.
    let length = 8;
    while (
      length < project.id.length &&
      ids.some((id) => id !== project.id && id.slice(-length) === project.id.slice(-length))
    )
      length += 4;
    return { project, suffix: ids.length > 1 ? project.id.slice(-length) : '' };
  });
}

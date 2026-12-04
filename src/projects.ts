import "./site.css";
import { PROJECTS } from "./content/projects";

const el = <K extends keyof HTMLElementTagNameMap>(tag: K, props: Partial<HTMLElementTagNameMap[K]> = {}, ...children: Node[]) => {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children);
  return node;
};

document.querySelector("#projects")!.append(
  ...PROJECTS.map((project) => {
    const metrics = el("dl");
    for (const metric of project.metrics) metrics.append(el("div", {}, el("dt", { textContent: metric.label }), el("dd", { textContent: metric.value })));
    const article = el(
      "article",
      { id: project.id },
      el("h2", { textContent: project.title }),
      el("p", { className: "tagline", textContent: project.tagline }),
      el("p", { textContent: project.problem }),
      el("p", { textContent: project.outcome }),
      metrics,
      el("p", { className: "stack", textContent: project.stack.join(" · ") }),
    );
    if (project.link) article.append(el("p", {}, el("a", { href: project.link.url, textContent: project.link.label })));
    return article;
  }),
);

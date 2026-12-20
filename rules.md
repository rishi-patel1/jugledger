# Frontend design rules

## Start with the product

- Ground the design in the product, its audience, and the primary job users come to do. Draw on the domain’s real content, vocabulary, and visual references. Follow the user’s explicit visual direction.
- If the product is undefined, propose a concrete subject, audience, and primary job, then confirm them before designing a product interface. A technical skeleton can stay neutral while the product brief takes shape.

## Work in two passes

1. **Plan and review.** Sketch the layout and alignment at desktop and mobile widths. Use a short ASCII wireframe to compare promising layouts. Specify four to six named core colors with hex values, a type scale, and the roles of one or two deliberately chosen typefaces. Identify the one visual or interactive moment that should stand out. Ask whether the same plan would suit an unrelated product, and revise any choices that could have come from either brief. Record what changed and why.
2. **Build and critique.** Implement the revised plan with clear CSS tokens and predictable selector specificity. Check desktop and mobile layouts and review screenshots when available. Verify readable contrast, visible keyboard focus, and reduced-motion behavior. Remove elements that add no information or support no action.

## Make the interface specific and clear

- Open with what users most need to see or do. Use a headline, image, demo, or interaction when it fits that job. Let one element carry the visual emphasis and keep the surrounding interface quiet.
- Give typography a deliberate hierarchy through scale, weight, width, and spacing. Keep body lines under about 80 characters by default and give serif body text a little more line height.
- Use borders, dividers, cards, and labels to clarify structure. Number real sequences. Check that familiar patterns such as identical card grids, decorative gradients, all-caps eyebrows, accent words, and repeated shadows have a reason to be there.
- Use motion sparingly. Favor motion that shows the result of an action. Give any automatic motion a specific purpose and respect reduced-motion preferences.

## Write for the person using the app

- Use plain, active, sentence-case copy. Name things the way the audience talks about them. Give each line one job and cut labels or explanations that merely repeat what is already clear.
- Label actions by their outcome, such as “Save changes.” Use the same terms across actions, confirmation, and errors.
- Use real or representative domain content. Make empty states point to the next useful action. Explain errors in specific terms and offer a way to recover when one exists.

=== Accelerate: A/B Testing, Personalization and Analytics ===
Contributors: humanmade
Tags: a/b testing, ab testing, split testing, personalization, analytics
Requires at least: 6.4
Tested up to: 7.1
Stable tag: STABLE_TAG
Requires PHP: 8.2
License: GPLv2 or later
License URI: https://www.gnu.org/licenses/gpl-2.0.html

A/B test and personalize any block in the WordPress block editor, with first-party analytics built in. Free up to a million page views a month.

== Description ==

Accelerate is a WordPress plugin for A/B testing, personalization and analytics, made by Human Made, the enterprise WordPress agency. It works inside the block editor: duplicate any block to test a new version, or show a different version to each audience, then read the results in wp-admin. It works with full-page caching, and the data comes from your own site, not a third-party tag.

Full documentation lives at [accelerateplugin.com/docs](https://www.accelerateplugin.com/docs/).

= A/B testing in the block editor =

* Test any block in a post, page or synced pattern: a headline, a button, an image, a call to action or a whole section.
* Test a post's title and featured image without duplicating a block, which suits headline testing on news and publishing sites.
* Read a live probability that each version is the best, at any time, instead of waiting for a fixed sample size.
* Traffic shifts toward the stronger version as evidence builds, so fewer visitors see the weaker one.
* Apply the winner in one click and it becomes the content.

= Personalization for different visitors =

* Show a different version of any block to each audience: by country, device, behaviour on your site, or UTM campaign.
* Build audiences without code and reuse them across the site.
* Everyone outside an audience sees the default block, and pages stay cacheable.

= First-party analytics in wp-admin =

* Visitors, page views, engaged time, sources and devices, per page and per block.
* The same data powers every A/B test and audience.
* Analytics data is stored in the EU and works with the WP Consent API.

= Content promotion =

* Broadcast blocks rotate campaigns or announcements through one slot, placed anywhere on the site, with performance tracked per block.

= For AI agents =

* Accelerate registers abilities through the WordPress Abilities API, available over MCP, so agents such as Claude Code or Cursor can read analytics, run A/B tests and personalize content. The Abilities API is in experimental preview.

= Pricing =

Free up to one million tracked page views a month, with A/B testing, personalization and analytics included and no credit card. Premium is $150 a month for up to ten million page views. Agency and Enterprise plans are scoped with you. See [accelerateplugin.com/pricing](https://www.accelerateplugin.com/pricing/).

== Screenshots ==

1. A/B testing: create versions of any block and let real visitor data pick the winner.
2. Personalization: show the right version of a block to each audience.
3. Audience builder: define and manage visitor segments without code.
4. Content promotion: place and rotate any block in chosen locations across the site.
5. Dashboard: track every test and personalized block in one place.

== Installation ==

1. Install and activate the plugin from Plugins > Add New.
2. Follow the prompts to register a free Accelerate account, which connects your site to the analytics service.
3. Open any post or page in the block editor to create your first A/B test or personalized block.

The [getting started guide](https://www.accelerateplugin.com/docs/getting-started/installation/) walks through each step.

== Frequently Asked Questions ==

= What does Accelerate do? =

It adds A/B testing, personalization, content promotion and first-party analytics to WordPress, inside the block editor. You test or personalize blocks where you already edit content, and read the results in wp-admin.

= Is Accelerate a good A/B testing plugin for a block-based site? =

That is what it is built for. Any block can become a test, and post titles and featured images can be tested too. If you need to test themes, menus or WooCommerce products, or you build pages with Elementor or Divi, a plugin such as Nelio A/B Testing covers more ground.

= Does it work with page builders? =

Accelerate works with the block editor. It does not test or personalize content built in page builders such as Elementor, Divi or Beaver Builder.

= Does it work with full-page caching? =

Yes. Every visitor receives the same cached page, and the right version of each block is selected in the visitor's browser, so your cache keeps working.

= Why do I need an Accelerate account? =

Accelerate's analytics run on its own analytics service, which collects and processes the data for your site. The account is free up to one million tracked page views a month.

= Where is the analytics data stored? =

In the EU, in AWS Frankfurt (eu-central-1). It is not transferred outside the EU or shared with third parties. Retention depends on your plan: 30 days on Free and 90 days on Premium. Analytics data is processed under the GDPR by Human Made Ltd, a UK registered company. The [data privacy documentation](https://www.accelerateplugin.com/docs/privacy/data-privacy/) lists every field collected.

= Does it respect visitor consent? =

Yes. Accelerate integrates the WP Consent API, so the same consent signal that governs the rest of your site governs Accelerate, and data about visitors is collected according to their consent status.

= Where did Reusable blocks go? =

WordPress core renamed Reusable blocks to Synced Patterns in 6.3. Accelerate can test and personalize synced patterns like any other block.

== Changelog ==

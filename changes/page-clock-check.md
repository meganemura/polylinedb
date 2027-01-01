## People

- The page refresh test accounts for a clock change between two requests.

## Agents

- When a minute boundary changes both the HTML and its ETag, the Worker integration test revalidates the new ETag once and still requires an empty 304.

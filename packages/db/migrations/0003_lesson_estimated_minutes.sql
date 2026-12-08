-- How long a lesson without a video takes, in whole minutes, as the teacher sets it.
-- Additive and nullable: a lesson with a video always shows the video's own length, and a text
-- lesson without a value keeps the estimate from its words (lessonDurationSeconds).

ALTER TABLE lesson ADD COLUMN estimated_minutes INTEGER
  CHECK (estimated_minutes IS NULL OR estimated_minutes BETWEEN 1 AND 600);

ALTER TABLE course_publication_lesson ADD COLUMN estimated_minutes INTEGER
  CHECK (estimated_minutes IS NULL OR estimated_minutes BETWEEN 1 AND 600);

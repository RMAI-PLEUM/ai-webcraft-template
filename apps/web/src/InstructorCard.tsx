import { shop, type ShopConfig } from '@lms/shop';

/** The teacher from shop.config.json: photo, name, title and a short bio. Nothing without a name. */
export function InstructorCard({
  instructor = shop.instructor,
  className = '',
}: {
  instructor?: ShopConfig['instructor'];
  className?: string;
}) {
  const { name, title, bio, portrait } = instructor;
  if (!name.trim()) return null;
  return (
    <section className={`shop-instructor ${className}`.trim()} aria-label={`ผู้สอน ${name}`}>
      {portrait.trim() && (
        <img
          className="shop-instructor-photo"
          src={portrait}
          alt={`ภาพของ ${name}`}
          loading="lazy"
        />
      )}
      <div>
        <p className="shop-instructor-label">ผู้สอน</p>
        <h2>{name}</h2>
        {title.trim() && <p className="shop-instructor-title">{title}</p>}
        {bio.trim() && <p className="shop-instructor-bio">{bio}</p>}
      </div>
    </section>
  );
}

const { MongoClient, ServerApiVersion, ObjectId } = require('mongodb');
const express = require('express');
const cors = require('cors');
const admin = require("firebase-admin");
const dotenv = require('dotenv');
const PORT = process.env.PORT || 5000;
dotenv.config();
const stripe = require("stripe")(process.env.STRIPE_SECRET_KEY);

const app = express();

// Middleware
app.use(cors());
app.use(express.json());


//firebase sdk
const serviceAccount = require('./serviceAccountKey.json');
admin.initializeApp({
    credential: admin.credential.cert(serviceAccount)
});


const uri = `mongodb+srv://${process.env.DB_USER}:${process.env.DB_PASS}@cluster0.xqfap2z.mongodb.net/?retryWrites=true&w=majority&appName=Cluster0`;
// Create a MongoClient with a MongoClientOptions object to set the Stable API version
const client = new MongoClient(uri, {
    serverApi: {
        version: ServerApiVersion.v1,
        strict: true,
        deprecationErrors: true,
    }
});

async function run() {
    try {
        // await client.connect(); // Connect to MongoDB before handling requests
        const db = client.db('techOrbit');
        const userCollection = db.collection('users');


        // Auth middleware
        const verifyFBToken = async (req, res, next) => {
            const authHeader = req.headers.authorization;
            if (!authHeader || !authHeader.startsWith('Bearer ')) {
                return res.status(401).send({ message: 'Unauthorized Access' });
            }

            const token = authHeader.split(' ')[1];

            try {
                const decoded = await admin.auth().verifyIdToken(token);
                req.decoded = decoded;
                next();
            } catch (error) {
                return res.status(403).send({ message: 'Forbidden Access' });
            }
        };



        //Admin verify middleware
        const verifyAdmin = async (req, res, next) => {
            const email = req.decoded.email;
            const query = { email };
            const user = await userCollection.findOne(query);
            console.log(user, user.role)
            if (!user || user.role !== 'admin') {
                return res.status(403).send({ message: 'Forbidden Access' })
            }
            next();
        }

        //Moderator verify middleware
        const verifyModerator = async (req, res, next) => {
            const email = req.decoded.email;
            const query = { email };
            const user = await userCollection.findOne(query);
            console.log(user, user.role)
            if (!user || user.role !== 'moderator') {
                return res.status(403).send({ message: 'Forbidden Access' })
            }
            next();
        }



        // Create User On Database
        app.post('/users', async (req, res) => {
            const email = req.body.email;
            const userExist = await userCollection.findOne({ email });

            if (userExist) {
                // Update last_log_in for existing user
                await userCollection.updateOne(
                    { email },
                    { $set: { last_log_in: new Date() } }
                );
                return res.status(200).json({ message: 'User exists. Login time updated.' });
            }

            // Create new user with last_log_in
            const user = {
                ...req.body,
                created_at: new Date(),
                last_log_in: new Date(),
                role: req.body.role || 'user'
            };

            const result = await userCollection.insertOne(user);
            res.status(201).json({ message: 'New user created', result });
        });

        //get all users
        app.get("/users", verifyFBToken, verifyAdmin, async (req, res) => {
            try {
                const users = await userCollection.find().toArray();
                res.send(users);
            } catch (error) {
                res.status(500).send({ message: "Failed to fetch users" });
            }
        });
        app.get('/users/subscription', verifyFBToken, async (req, res) => {
            try {
                const email = req.query.email;
                if (!email) return res.status(400).send({ error: 'Email is required' });

                const user = await db.collection('users').findOne({ email });
                if (!user) return res.status(404).send({ error: 'User not found' });

                res.send(user);
            } catch (err) {
                console.error('Error fetching user info:', err);
                res.status(500).send({ error: 'Internal Server Error' });
            }
        });


        // PATCH Update user role
        app.patch("/users/:id", verifyFBToken, verifyAdmin, async (req, res) => {
            const userId = req.params.id;
            const { role } = req.body;

            try {
                const result = await userCollection.updateOne(
                    { _id: new ObjectId(userId) },
                    { $set: { role } }
                );

                res.send(result);
            } catch (error) {
                res.status(500).send({ message: "Failed to update user role" });
            }
        });

        // GET user role by email
        app.get('/users/:email/role', verifyFBToken, async (req, res) => {
            const email = req.params.email;
            const user = await userCollection.findOne({ email });
            if (!user) return res.status(404).json({ message: 'User not found' });
            res.json({ role: user.role || 'user' });
        });

        // Update Verified Status and Subscription
        app.post('/users/verified', verifyFBToken, async (req, res) => {
            try {
                const { email, verifiedAt } = req.body;
                if (!email) {
                    return res.status(400).json({ error: 'Email is required' });
                }
                const result = await userCollection.updateOne(
                    { email },
                    {
                        $set: {
                            isSubscribed: true,
                            verifiedAt: verifiedAt || new Date()
                        }
                    }
                );
                res.json({ success: true, result });
            } catch (error) {
                console.error('Error updating verified status:', error);
                res.status(500).json({ error: 'Internal server error' });
            }
        });


        //Payment Intents
        app.post('/create-payment-intent', verifyFBToken, async (req, res) => {
            const { price, couponCode } = req.body;

            if (!price || price <= 0) {
                return res.status(400).send({ error: 'Invalid price' });
            }

            let finalPrice = price;

            try {
                if (couponCode) {
                    const coupon = await couponCollection.findOne({ code: couponCode });

                    if (!coupon) {
                        return res.status(400).send({ error: 'Invalid coupon code' });
                    }

                    const now = new Date();
                    const expiry = new Date(coupon.expiry);
                    if (expiry < now) {
                        return res.status(400).send({ error: 'Coupon has expired' });
                    }

                    finalPrice = finalPrice - coupon.discount;
                    if (finalPrice < 0) finalPrice = 0;
                }

                const paymentIntent = await stripe.paymentIntents.create({
                    amount: Math.round(finalPrice * 100),
                    currency: 'usd',
                    payment_method_types: ['card'],
                });

                res.send({ clientSecret: paymentIntent.client_secret });
            } catch (error) {
                console.error('Stripe create payment intent error:', error);
                res.status(500).send({ error: error.message });
            }
        });

        app.get('/users/verified/:email', verifyFBToken, async (req, res) => {
            const email = req.params.email;
            const user = await userCollection.findOne({ email });
            res.send({
                isSubscribed: user?.isSubscribed || false,
                price: 199, // you can make this dynamic if needed
            });
        });



        const productsCollection = db.collection('products');
        // Add Product (Create)
        app.post('/products', verifyFBToken, async (req, res) => {
            try {
                const { owner } = req.body;
                if (!owner?.email) return res.status(400).send({ error: 'Owner email is required' });

                // Check user subscription status
                const user = await userCollection.findOne({ email: owner.email });
                const isSubscribed = user?.isSubscribed;

                // Count how many products this user already added
                const productCount = await productsCollection.countDocuments({ 'owner.email': owner.email });

                // If not subscribed and already posted a product
                if (!isSubscribed && productCount >= 1) {
                    return res.status(403).json({
                        error: 'Please subscribe to add more.'
                    });
                }

                const product = {
                    ...req.body,
                    createdAt: new Date(),
                    votes: []
                };

                const result = await productsCollection.insertOne(product);
                res.status(201).json({ success: true, result });
            } catch (error) {
                console.error('Error saving product:', error);
                res.status(500).json({ success: false, error: 'Failed to save product' });
            }
        });


        // Get All Products - newest first
        app.get("/products/all", verifyFBToken, async (req, res) => {
            try {
                const { search = "", page = 1, limit = 6, sort = "newest" } = req.query;
                const skip = (page - 1) * limit;

                const sortOrder = sort === "oldest" ? 1 : -1; 

                const query = search
                    ? { name: { $regex: search, $options: "i" } }
                    : {};

                const productsCursor = productsCollection
                    .find(query)
                    .sort({ createdAt: sortOrder })
                    .skip(Number(skip))
                    .limit(Number(limit));

                const products = await productsCursor.toArray();
                const total = await productsCollection.countDocuments(query);

                res.json({ products, total });
            } catch (error) {
                console.error("Failed to fetch products:", error);
                res.status(500).json({ error: "Failed to fetch products" });
            }
        });


        // Get all products for a user
        app.get('/products/user/:email', verifyFBToken, async (req, res) => {
            const { email } = req.params;
            const products = await productsCollection.find({ 'owner.email': email }).toArray();
            res.send(products);
        });

        // Delete a product
        app.delete('/products/:id', verifyFBToken, async (req, res) => {
            const id = req.params.id;
            const result = await productsCollection.deleteOne({ _id: new ObjectId(id) });
            res.send(result);
        });



        // Update product by ID
        app.patch('/products/:id', verifyFBToken, async (req, res) => {
            const { id } = req.params;
            const updatedData = req.body;

            const result = await productsCollection.updateOne(
                { _id: new ObjectId(id) },
                { $set: updatedData }
            );

            res.send(result);
        });


        //Update product status
        app.patch("/products/status/:id", verifyFBToken, async (req, res) => {
            try {
                const { id } = req.params;
                const { status } = req.body;
                const result = await productsCollection.updateOne(
                    { _id: new ObjectId(id) },
                    { $set: { status } }
                );
                if (result.modifiedCount === 0) {
                    return res.status(404).json({ error: "Product not found or status not updated" });
                }
                res.sendStatus(200);
            } catch (err) {
                console.error(err);
                res.status(500).json({ error: "Failed to update status" });
            }
        });

        //Mark as featured
        app.patch("/products/featured/:id", verifyFBToken, verifyModerator, async (req, res) => {
            try {
                const { id } = req.params;
                const result = await productsCollection.updateOne(
                    { _id: new ObjectId(id) },
                    { $set: { featured: true } }
                );
                if (result.modifiedCount === 0) {
                    return res.status(404).json({ error: "Product not found or not updated" });
                }
                res.sendStatus(200);
            } catch (err) {
                console.error(err);
                res.status(500).json({ error: "Failed to update featured status" });
            }
        });

        //Get all featrured Products
        app.get("/products/featured", async (req, res) => {
            try {
                const featuredProducts = await productsCollection
                    .find({ featured: true, status: "accepted" })
                    .sort({ createdAt: -1 })
                    .limit(4)
                    .toArray();

                res.json(featuredProducts);
            } catch (err) {
                console.error(err);
                res.status(500).json({ error: "Failed to fetch featured products" });
            }
        });

        //Get voted products
        app.patch("/products/upvote/:id", verifyFBToken, async (req, res) => {
            const { id } = req.params;
            const { email } = req.body;

            try {
                const product = await productsCollection.findOne({ _id: new ObjectId(id) });

                if (!product) return res.status(404).json({ error: "Product not found" });

                if (product.owner.email === email) {
                    return res.status(403).json({ error: "You cannot vote on your own product" });
                }

                if (product.votes?.includes(email)) {
                    return res.status(400).json({ error: "Already voted" });
                }

                const updatedVotes = product.votes ? [...product.votes, email] : [email];

                await productsCollection.updateOne(
                    { _id: new ObjectId(id) },
                    { $set: { votes: updatedVotes } }
                );

                res.status(200).json({ message: "Voted successfully" });
            } catch (err) {
                res.status(500).json({ error: "Failed to vote" });
            }
        });

        // Get trending products
        app.get("/products/trending", async (req, res) => {
            try {
                const trendingProducts = await productsCollection
                    .aggregate([
                        {
                            $match: { status: "accepted" },
                        },
                        {
                            $addFields: {
                                voteCount: { $size: { $ifNull: ["$votes", []] } },
                            },
                        },
                        {
                            $sort: { voteCount: -1 },
                        },
                        { $limit: 8 }
                    ])
                    .toArray();

                res.send(trendingProducts);
            } catch (err) {
                console.error(err);
                res.status(500).json({ error: "Failed to fetch trending products" });
            }
        });

        //get all products to show
        app.get("/products/all", async (req, res) => {
            try {
                const search = req.query.search || "";
                const page = parseInt(req.query.page) || 1;
                const limit = parseInt(req.query.limit) || 6;
                const skip = (page - 1) * limit;

                const query = {
                    status: "accepted",
                    tags: { $regex: search, $options: "i" }
                };

                const total = await productsCollection.countDocuments(query);

                const result = await productsCollection
                    .find(query)
                    .sort({ createdAt: -1 })
                    .skip(skip)
                    .limit(limit)
                    .toArray();

                res.send({ products: result, total });
            } catch (err) {
                console.error(err);
                res.status(500).json({ error: "Failed to fetch products" });
            }
        });


        //Get Products by id
        app.get("/products/:id", verifyFBToken, async (req, res) => {
            try {
                const id = req.params.id;

                const product = await productsCollection.findOne({ _id: new ObjectId(id) });

                if (!product) {
                    return res.status(404).send({ error: "Product not found" });
                }

                res.send(product);
            } catch (error) {
                console.error("Error fetching product by ID:", error);
                res.status(500).send({ error: "Internal server error" });
            }
        });

        const reviewsCollection = db.collection("reviews");
        // POST /reviews 
        app.post("/reviews", verifyFBToken, async (req, res) => {
            try {
                const reviewData = req.body;
                reviewData.createdAt = new Date();

                const result = await reviewsCollection.insertOne(reviewData);
                res.send({ message: "Review submitted successfully", insertedId: result.insertedId });
            } catch (error) {
                console.error(error);
                res.status(500).send({ error: "Failed to submit review" });
            }
        });

        // GET reviews
        app.get("/reviews/:productId", verifyFBToken, async (req, res) => {
            try {
                const productId = req.params.productId;
                const query = { productId: productId };
                const reviews = await reviewsCollection.find(query).sort({ createdAt: -1 }).toArray();
                res.send(reviews);
            } catch (error) {
                console.error(error);
                res.status(500).send({ error: "Failed to fetch reviews" });
            }
        });

        const reportsCollection = db.collection("reports");
        //post reports in reports colelctions
        app.post("/reports", verifyFBToken, async (req, res) => {
            const report = req.body;
            const result = await reportsCollection.insertOne({ ...report, reportedAt: new Date() });
            res.send(result);
        });

        app.get("/reports", verifyFBToken, verifyModerator, async (req, res) => {
            try {
                const reports = await reportsCollection.find().toArray();
                res.send(reports);
            } catch (err) {
                console.error(err);
                res.status(500).send({ message: "Failed to fetch reports" });
            }
        });


        //delete report from report collection
        app.delete("/reports/:id", verifyFBToken, verifyModerator, async (req, res) => {
            const id = req.params.id;
            const result = await reportsCollection.deleteOne({ _id: new ObjectId(id) });
            res.send(result);
        });

        //Coupon Collections
        const coupons = db.collection('coupons');
        // Add new coupon
        app.post('/coupons', verifyFBToken, verifyAdmin, async (req, res) => {
            const coupon = req.body;
            try {
                const result = await coupons.insertOne({
                    ...coupon,
                    createdAt: new Date()
                });
                res.status(201).json(result);
            } catch (err) {
                res.status(500).json({ message: 'Failed to add coupon', error: err });
            }
        });

        // Get all coupons
        app.get('/coupons', verifyFBToken, verifyAdmin, async (req, res) => {
            try {
                const allCoupons = await coupons.find().sort({ createdAt: -1 }).toArray();
                res.json(allCoupons);
            } catch (err) {
                res.status(500).json({ message: 'Failed to fetch coupons' });
            }
        });

        // update coupons
        app.put('/coupons/:id', verifyFBToken, verifyAdmin, async (req, res) => {
            const { id } = req.params;
            const updatedData = req.body;

            try {
                const result = await db.collection('coupons').updateOne(
                    { _id: new ObjectId(id) },
                    { $set: updatedData }
                );
                res.send(result);
            } catch (error) {
                res.status(500).send({ message: 'Failed to update coupon' });
            }
        });

        // DELETE coupons
        app.delete('/coupons/:id', verifyFBToken, verifyAdmin, async (req, res) => {
            const { id } = req.params;

            try {
                const result = await db.collection('coupons').deleteOne({ _id: new ObjectId(id) });
                res.send(result);
            } catch (error) {
                res.status(500).send({ message: 'Failed to delete coupon' });
            }
        });

        // GET all non-expired coupons
        app.get('/coupons/valid-coupons', async (req, res) => {
            const currentDate = new Date().toISOString().split("T")[0];
            try {
                const coupons = await db.collection('coupons').find({
                    expiry: { $gte: currentDate }
                }).toArray();
                res.send(coupons);
            } catch (error) {
                res.status(500).send({ message: "Failed to fetch valid coupons" });
            }
        });


        //Get admin stated to show data in admin statistics page
        app.get("/admin-stats", verifyFBToken, verifyAdmin, async (req, res) => {
            try {
                const [totalUsers, totalProducts, acceptedProducts, pendingProducts, totalReviews] = await Promise.all([
                    userCollection.countDocuments(),
                    productsCollection.countDocuments(),
                    productsCollection.countDocuments({ status: "accepted" }),
                    productsCollection.countDocuments({ status: "pending" }),
                    reviewsCollection.countDocuments()
                ]);

                res.send({
                    totalUsers,
                    totalProducts,
                    acceptedProducts,
                    pendingProducts,
                    totalReviews
                });
            } catch (error) {
                console.error("Error fetching admin stats:", error);
                res.status(500).send({ error: "Failed to fetch admin statistics" });
            }
        });
        app.get('/users/top-contributors', async (req, res) => {
            try {
                const users = await db.collection('users').find().toArray();

                const contributors = [];
                for (const user of users) {
                    const productCount = await db.collection('products').countDocuments({
                        'owner.email': user.email
                    });

                    if (productCount > 0) {
                        const latestProduct = await db.collection('products').findOne(
                            { 'owner.email': user.email },
                            { sort: { createdAt: -1 } }
                        );

                        contributors.push({
                            name: user.name,
                            email: user.email,
                            image: latestProduct?.owner?.photo || '',
                            count: productCount
                        });
                    }
                }

                // Sort by product count
                const topContributors = contributors.sort((a, b) => b.count - a.count).slice(0, 7);

                res.send(topContributors);
            } catch (error) {
                console.error('Error fetching top contributors:', error);
                res.status(500).send({ message: 'Something went wrong' });
            }
        });



        // Ping DB to confirm connection
        // await client.db("admin").command({ ping: 1 });
        // console.log("Pinged your deployment. Successfully connected to MongoDB!");
    } catch (err) {
        console.error('MongoDB connection error:', err);
    }
}

run().catch(console.dir);


// Test route
app.get('/', (req, res) => {
    res.send('TechOrbit API is running');
});


app.listen(PORT, () => {
    console.log(`Server is running on port ${PORT}`);
});